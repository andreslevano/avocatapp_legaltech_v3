// Empresa emails (Spanish, plain text + HTML). Pure — unit tested.

import { esc, layout } from '@/lib/data-requests/emails';
import { ROLE_LABEL, type OrgRole } from './core';

/** To the invitee: "{Quien} te invita a {Empresa} en Avocat". */
export function inviteEmail(o: { inviterName: string; orgName: string; role: OrgRole; link: string; days: number }) {
  const subject = `${o.inviterName} te invita a ${o.orgName} en Avocat`;
  const role = ROLE_LABEL[o.role].toLowerCase();
  const text = [
    `${o.inviterName} te invita a unirte a ${o.orgName} en Avocat como ${role}.`, '',
    `Aceptar la invitación: ${o.link}`, '',
    'Si ya tienes cuenta en Avocat, entra con este mismo email: tu espacio personal no cambia y cambias de espacio con un clic.',
    `La invitación caduca en ${o.days} días. Si no la esperabas, ignora este mensaje.`,
  ].join('\n');
  const html = layout([
    `<strong>${esc(o.inviterName)}</strong> te invita a unirte a <strong>${esc(o.orgName)}</strong> en Avocat como ${esc(role)}.`,
    'Si ya tienes cuenta en Avocat, entra con este mismo email: tu espacio personal no cambia y cambias de espacio con un clic.',
  ], { href: o.link, label: 'Aceptar la invitación' }, `La invitación caduca en ${o.days} días. Si no la esperabas, ignora este mensaje.`);
  return { subject, text, html };
}

/** To the org admins: "{Persona} quiere unirse a {Empresa}". */
export function joinRequestEmail(o: { requester: string; orgName: string; link: string }) {
  const subject = `${o.requester} quiere unirse a ${o.orgName}`;
  const text = [`${o.requester} ha pedido unirse a ${o.orgName} con un email de vuestro dominio.`, '', `Revisar la solicitud: ${o.link}`].join('\n');
  const html = layout([`<strong>${esc(o.requester)}</strong> ha pedido unirse a <strong>${esc(o.orgName)}</strong> con un email de vuestro dominio.`, 'Nadie entra sin que un administrador lo apruebe.'],
    { href: o.link, label: 'Revisar la solicitud' }, 'Recibes este email porque administras esta empresa en Avocat.');
  return { subject, text, html };
}
