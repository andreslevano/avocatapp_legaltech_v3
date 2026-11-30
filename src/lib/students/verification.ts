// Estudiante plan (D4): checkout only after the student status is verified. Pure, unit tested.
//   · The login email is a verified university address → verified at once (method 'email_domain').
//   · Otherwise → 'pending_verification' and an admin approves or rejects it (/admin/estudiantes).
// The allowlist is the built-in list below plus STUDENT_EMAIL_DOMAINS (comma separated) — any subdomain
// of a listed domain counts (alumnos.uc3m.es). Public mailboxes never count.

export type StudentStatus = 'verified' | 'pending_verification' | 'rejected';

export interface StudentVerification {
  status: StudentStatus;
  method: 'email_domain' | 'manual';
  /** The university address the decision is about (login email or the one the student typed). */
  email: string;
  note?: string;
  requestedAt?: unknown;
  decidedAt?: unknown;
  decidedBy?: string;
}

/** Spanish universities (public and private) + the generic academic TLD patterns below. */
export const UNIVERSITY_DOMAINS = [
  'ucm.es', 'uam.es', 'uc3m.es', 'urjc.es', 'uah.es', 'upm.es', 'ub.edu', 'uab.cat', 'upf.edu', 'udl.cat', 'urv.cat', 'udg.edu',
  'uv.es', 'upv.es', 'ua.es', 'umh.es', 'uji.es', 'us.es', 'upo.es', 'ugr.es', 'uma.es', 'uca.es', 'uco.es', 'uhu.es', 'ujaen.es',
  'ual.es', 'unia.es', 'usal.es', 'uva.es', 'unileon.es', 'ubu.es', 'unizar.es', 'ehu.eus', 'uniovi.es', 'unican.es', 'unirioja.es',
  'unavarra.es', 'udc.es', 'usc.es', 'uvigo.es', 'um.es', 'upct.es', 'uib.es', 'uib.cat', 'ulpgc.es', 'ull.edu.es', 'unex.es', 'uclm.es',
  'uned.es', 'unav.edu', 'deusto.es', 'comillas.edu', 'ceu.es', 'uspceu.com', 'ufv.es', 'nebrija.es', 'universidadeuropea.es',
  'uax.es', 'udima.es', 'uoc.edu', 'unir.net', 'ucv.es', 'ucam.edu', 'ie.edu', 'esade.edu', 'uic.es', 'uao.es', 'usj.es', 'uloyola.es',
];

const PUBLIC = ['gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.es', 'outlook.com', 'outlook.es', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.es', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'gmx.com', 'aol.com'];

export const domainOf = (email: string | null | undefined) => (email ?? '').trim().toLowerCase().split('@')[1] ?? '';

export function parseDomains(v: string | undefined | null): string[] {
  return (v ?? '').split(',').map(d => d.trim().toLowerCase().replace(/^@/, '')).filter(d => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d));
}

const under = (domain: string, root: string) => domain === root || domain.endsWith(`.${root}`);

export function isUniversityEmail(email: string | null | undefined, extra: string[] = []): boolean {
  const d = domainOf(email);
  if (!d || PUBLIC.includes(d)) return false;
  if ([...UNIVERSITY_DOMAINS, ...extra].some(root => under(d, root))) return true;
  // Generic academic patterns: *.edu, *.edu.xx, *.ac.xx (e.g. uchile.cl uses .cl — add it to the list).
  return /\.edu$/.test(d) || /\.edu\.[a-z]{2}$/.test(d) || /\.ac\.[a-z]{2}$/.test(d);
}

/**
 * What a verification request results in. Only a VERIFIED login email at a university verifies at once;
 * an address the student types is not proven to be theirs, so it goes to manual review.
 */
export function decideVerification(input: {
  loginEmail: string | null | undefined;
  loginEmailVerified: boolean;
  universityEmail?: string | null;
  note?: string | null;
  current?: Pick<StudentVerification, 'status'> | null;
  extraDomains?: string[];
}): Omit<StudentVerification, 'requestedAt' | 'decidedAt'> {
  if (input.current?.status === 'verified') return { ...(input.current as StudentVerification) };
  const extra = input.extraDomains ?? [];
  if (input.loginEmailVerified && isUniversityEmail(input.loginEmail, extra)) {
    return { status: 'verified', method: 'email_domain', email: String(input.loginEmail).toLowerCase() };
  }
  const typed = (input.universityEmail ?? '').trim().toLowerCase();
  return {
    status: 'pending_verification', method: 'manual',
    email: typed || String(input.loginEmail ?? '').toLowerCase(),
    ...(input.note?.trim() ? { note: input.note.trim().slice(0, 500) } : {}),
  };
}

export const canBuyStudentPlan = (v: Pick<StudentVerification, 'status'> | null | undefined) => v?.status === 'verified';
