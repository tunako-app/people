// The few sentences the server writes itself (to do items, cards, departure lines). French is the default
// of the suite; an `Accept-Language: en` asks for English. Everything else on screen is the web's.
export type Lang = 'fr' | 'en';

const TEXT = {
  approveLeave: {
    fr: (name: string, from: string, to: string) => `Valider le congé de ${name}, du ${from} au ${to}`,
    en: (name: string, from: string, to: string) => `Approve ${name}'s leave, ${from} to ${to}`,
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
    fr: (name: string, day: string) => `Bilan de période d'essai de ${name}, fin le ${day}`,
    en: (name: string, day: string) => `Probation review for ${name}, ends ${day}`,
  },
  guestEnds: {
    fr: (name: string, day: string) => `Le compte de ${name} expire le ${day}`,
    en: (name: string, day: string) => `${name}'s account expires on ${day}`,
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
    fr: (from: string, to: string) => `Du ${from} au ${to}`,
    en: (from: string, to: string) => `${from} to ${to}`,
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
