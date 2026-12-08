// SessionPanel + TranscriptView strings.
const panel = {
  fr: {
    // SessionPanel
    'panel.subAgent': 'sous-agent',
    'panel.rename': 'Renommer',
    'panel.resume': 'Reprendre',
    'panel.favorite': 'Favori',
    'panel.pin': 'Épingler',
    'panel.openFolder': 'Ouvrir le dossier',
    'panel.openInIde': "Ouvrir dans l'IDE",
    'panel.trash': 'Mettre à la corbeille',
    'panel.tabOverview': 'Aperçu',
    'panel.tabDetails': 'Détails',
    // Coût & jetons (onglet Détails)
    'panel.usageTitle': 'Coût & jetons (estimation)',
    'panel.usageTotal': '{count} jetons au total',
    'panel.usageInput': 'Entrée',
    'panel.usageOutput': 'Sortie',
    'panel.usageCacheRead': 'Cache (lecture)',
    'panel.usageCacheWrite': 'Cache (écriture)',
    'panel.costDisclaimer':
      "Estimation d'après les tarifs API publics (juin 2026), pas une facture : un abonnement Claude Pro/Max n'est pas facturé au jeton. Modifiable dans pricing.ts.",
    'panel.fieldProject': 'Projet',
    'panel.fieldFolder': 'Dossier',
    'panel.fieldBranch': 'Branche',
    'panel.fieldClaudeVersion': 'Version Claude',
    'panel.fieldMessages': 'Messages',
    'panel.fieldCreated': 'Créée',
    'panel.fieldModified': 'Modifiée',
    'panel.fieldSize': 'Taille',
    'panel.fieldTitle': 'Titre',
    'panel.fieldId': 'ID',
    'panel.fieldFile': 'Fichier',
    'panel.dangerZone': 'Zone de danger',
    'panel.dangerDescription':
      'Supprime définitivement le fichier de session (sans passer par la corbeille).',
    'panel.deletePermanently': 'Supprimer définitivement',
    // TranscriptView
    'transcript.readError': 'Lecture impossible : {error}',
    'transcript.loading': 'Lecture de la conversation…',
    'transcript.empty': 'Aucun message lisible dans cette session.',
    'transcript.roleUser': 'Vous',
    'transcript.roleAssistant': 'Claude'
  } as Record<string, string>,
  en: {
    // SessionPanel
    'panel.subAgent': 'sub-agent',
    'panel.rename': 'Rename',
    'panel.resume': 'Resume',
    'panel.favorite': 'Favorite',
    'panel.pin': 'Pin',
    'panel.openFolder': 'Open folder',
    'panel.openInIde': 'Open in IDE',
    'panel.trash': 'Move to trash',
    'panel.tabOverview': 'Overview',
    'panel.tabDetails': 'Details',
    // Cost & tokens (Details tab)
    'panel.usageTitle': 'Cost & tokens (estimate)',
    'panel.usageTotal': '{count} tokens total',
    'panel.usageInput': 'Input',
    'panel.usageOutput': 'Output',
    'panel.usageCacheRead': 'Cache (read)',
    'panel.usageCacheWrite': 'Cache (write)',
    'panel.costDisclaimer':
      'Estimated from public API list prices (June 2026), not a bill: a Claude Pro/Max subscription is not billed per token. Editable in pricing.ts.',
    'panel.fieldProject': 'Project',
    'panel.fieldFolder': 'Folder',
    'panel.fieldBranch': 'Branch',
    'panel.fieldClaudeVersion': 'Claude version',
    'panel.fieldMessages': 'Messages',
    'panel.fieldCreated': 'Created',
    'panel.fieldModified': 'Modified',
    'panel.fieldSize': 'Size',
    'panel.fieldTitle': 'Title',
    'panel.fieldId': 'ID',
    'panel.fieldFile': 'File',
    'panel.dangerZone': 'Danger zone',
    'panel.dangerDescription':
      'Permanently deletes the session file (bypassing the trash).',
    'panel.deletePermanently': 'Delete permanently',
    // TranscriptView
    'transcript.readError': 'Unable to read: {error}',
    'transcript.loading': 'Reading the conversation…',
    'transcript.empty': 'No readable message in this session.',
    'transcript.roleUser': 'You',
    'transcript.roleAssistant': 'Claude'
  } as Record<string, string>
}
export default panel
