// The few sentences the server writes itself (to do items, cards, departure lines). French is the default
// of the suite; an `Accept-Language: en` asks for English. Everything else on screen is the web's.
export type Lang = 'fr' | 'en';

/** A calendar day as a person reads it ("4 janvier 2027"), never the ISO form. UTC so the day never shifts. */
export function day(lang: Lang, iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);
}

const TEXT = {
  approveLeave: {
    fr: (name: string, from: string, to: string) =>
      `Valider le congé de ${name}, du ${day('fr', from)} au ${day('fr', to)}`,
    en: (name: string, from: string, to: string) =>
      `Approve ${name}'s leave, ${day('en', from)} to ${day('en', to)}`,
  },
  approve: { fr: 'Approuver', en: 'Approve' },
  refuse: { fr: 'Refuser', en: 'Refuse' },
  done: { fr: 'Fait', en: 'Done' },
  confirm: { fr: 'Confirmer', en: 'Confirm' },
  correction: {
    fr: (name: string) => `Valider la correction de congé de ${name}`,
    en: (name: string) => `Approve ${name}'s leave correction`,
  },
  probation: {
    fr: (name: string, d: string) => `Bilan de période d'essai de ${name}, fin le ${day('fr', d)}`,
    en: (name: string, d: string) => `Probation review for ${name}, ends ${day('en', d)}`,
  },
  guestEnds: {
    fr: (name: string, d: string) => `Le compte de ${name} expire le ${day('fr', d)}`,
    en: (name: string, d: string) => `${name}'s account expires on ${day('en', d)}`,
  },
  immediateDeparture: {
    fr: (name: string) => `Départ immédiat de ${name}`,
    en: (name: string) => `Immediate departure of ${name}`,
  },
  cardEmployee: { fr: 'Fiche salarié', en: 'Employee' },
  cardTeam: { fr: 'Équipe', en: 'Team' },
  cardLeave: { fr: 'Demande de congé', en: 'Leave request' },
  members: { fr: (n: number) => `${n} personnes`, en: (n: number) => `${n} people` },
  leaveBetween: {
    fr: (from: string, to: string) => `Du ${day('fr', from)} au ${day('fr', to)}`,
    en: (from: string, to: string) => `${day('en', from)} to ${day('en', to)}`,
  },
  dep_id: {
    fr: 'Désactiver le compte ID et révoquer les sessions',
    en: 'Disable the ID account and end sessions',
  },
  dep_mail: {
    fr: 'Rediriger la boîte mail vers le manager, puis l’archiver',
    en: 'Redirect the mailbox to the manager, then archive it',
  },
  dep_chat: { fr: 'Retirer des canaux privés', en: 'Remove from private channels' },
  dep_drive: { fr: 'Transférer les fichiers au successeur', en: 'Transfer the files to the successor' },
  dep_tasks: { fr: 'Réaffecter les tâches ouvertes', en: 'Reassign the open tasks' },
  dep_crm: { fr: 'Réaffecter les comptes CRM', en: 'Reassign the CRM accounts' },
  dep_expenses: { fr: 'Solder les notes de frais', en: 'Settle the expense reports' },
  dep_vault: {
    fr: 'Retirer des coffres et renouveler les secrets partagés',
    en: 'Remove from vaults and renew shared secrets',
  },
  dep_devices: { fr: 'Récupérer le matériel', en: 'Collect the equipment' },
  dep_hr: {
    fr: 'Clôturer le départ (dossier RH, documents de sortie)',
    en: 'Close the departure (HR folder, exit documents)',
  },
} as const;

type Key = keyof typeof TEXT;
type Entry<K extends Key> = (typeof TEXT)[K]['fr'];

export function tr<K extends Key>(lang: Lang, key: K): Entry<K> {
  return TEXT[key][lang] as Entry<K>;
}

export const langOf = (header: string | undefined): Lang =>
  header?.toLowerCase().startsWith('en') ? 'en' : 'fr';
