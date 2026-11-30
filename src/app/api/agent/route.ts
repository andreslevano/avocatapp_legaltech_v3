import { requirePaidCaller } from '@/lib/billing/server';
import OpenAI from 'openai';
import { NextRequest } from 'next/server';
import type { UserPlan } from '@/lib/auth';
import { buildSystemPrompt } from '@/lib/agent-prompts';
import { pdfText } from '@/lib/pdf-text';
import { chargeForRequest, isChargeResponse, type Charge } from '@/lib/credits/route';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

interface FilePayload { name: string; mimeType: string; base64: string; }

async function extractDocumentText(doc: FilePayload): Promise<string> {
  const buffer = Buffer.from(doc.base64, 'base64');
  const ext = doc.name.split('.').pop()?.toLowerCase() ?? '';

  try {
    if (doc.mimeType === 'application/pdf' || ext === 'pdf') {
      return (await pdfText(buffer)).slice(0, 12000);
    }

    if (doc.mimeType.includes('word') || ['docx', 'doc'].includes(ext)) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mammoth = require('mammoth');
      const result = await mammoth.extractRawText({ buffer });
      return (result.value ?? '').slice(0, 12000);
    }

    if (doc.mimeType.includes('sheet') || doc.mimeType.includes('excel') || ['xlsx', 'xls'].includes(ext)) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const XLSX = require('xlsx');
      const workbook = XLSX.read(buffer, { type: 'buffer' });
      let text = '';
      for (const sheetName of workbook.SheetNames) {
        const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName]);
        text += `[Hoja: ${sheetName}]\n${csv}\n\n`;
      }
      return text.slice(0, 12000);
    }
  } catch {
    // extraction failed — fall through to filename-only fallback
  }

  return `[${doc.name} — no se pudo extraer el texto]`;
}

export async function POST(req: NextRequest) {
  const caller = await requirePaidCaller(req);
  if (caller instanceof Response) return caller;

  let charged: Charge | null = null;
  try {
    const { message, attachments, documents, caseContext, history, userPlan, tool, creditBatch } =
      (await req.json()) as {
        /** Which tool is calling (credits): generación → documento, extracción → extraccion. */
        tool?: 'generacion' | 'extraccion';
        /** Extracción: one id per batch of files (the legacy Particular credit is charged once per batch). */
        creditBatch?: string;
        message: string;
        attachments?: FilePayload[];   // images → vision
        documents?: FilePayload[];    // PDF/DOCX/XLSX → text extraction
        caseContext?: object;
        history: Array<{ role: 'user' | 'assistant'; content: string }>;
        userPlan: UserPlan;
      };

    if (!message?.trim() && !attachments?.length && !documents?.length) {
      return new Response('Missing message', { status: 400 });
    }

    // Credits (docs/empresa/PLAN.md §2 #2): charged before the model call, refunded if it fails.
    const action = tool === 'generacion' ? 'documento' : tool === 'extraccion' ? 'extraccion' : 'consulta';
    const batch = typeof creditBatch === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(creditBatch) ? creditBatch : undefined;
    const charge = await chargeForRequest(req, caller, action, { route: '/api/agent', tool: tool ?? 'agent' }, {
      legacy: tool === 'generacion' || tool === 'extraccion',
      legacyKey: batch ? `batch_${batch}` : undefined,
    });
    if (isChargeResponse(charge)) return charge;
    charged = charge;

    const systemPrompt = buildSystemPrompt(userPlan ?? 'Autoservicio', caseContext);

    // Extract text from binary documents server-side and append to message
    let fullMessage = message ?? '';
    if (documents?.length) {
      const extracted = await Promise.all(documents.map(extractDocumentText));
      for (let i = 0; i < documents.length; i++) {
        fullMessage += `\n\n[Documento adjunto: ${documents[i].name}]\n${extracted[i]}`;
      }
    }

    // Build user content — text only or multi-part with vision images
    type ContentPart =
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string; detail: 'auto' } };

    const imageAttachments = (attachments ?? []).filter(a => a.mimeType.startsWith('image/'));

    const userContent: string | ContentPart[] =
      imageAttachments.length > 0
        ? [
            { type: 'text', text: fullMessage || 'Analiza la imagen adjunta.' },
            ...imageAttachments.map(a => ({
              type: 'image_url' as const,
              image_url: { url: `data:${a.mimeType};base64,${a.base64}`, detail: 'auto' as const },
            })),
          ]
        : fullMessage;

    const stream = await openai.chat.completions.create({
      model: 'gpt-4o',
      stream: true,
      messages: [
        { role: 'system', content: systemPrompt },
        ...(history ?? []),
        { role: 'user', content: userContent },
      ],
      max_tokens: 4000,
      temperature: 0.7,
    });

    const encoder = new TextEncoder();
    let wrote = false;
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            const text = chunk.choices[0]?.delta?.content ?? '';
            if (text) { wrote = true; controller.enqueue(encoder.encode(text)); }
          }
          if (!wrote) await charge.refund('empty answer');
          controller.close();
        } catch (e) {
          if (!wrote) await charge.refund('model stream failed');
          controller.error(e);
        }
      },
    });

    return new Response(readable, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  } catch (err) {
    console.error('[api/agent]', err);
    await charged?.refund('agent failed');
    return new Response('Internal server error', { status: 500 });
  }
}
