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
      "Équivalent aux tarifs publics des API Anthropic, Google et OpenAI (décembre 2026), à titre indicatif. Avec un abonnement (Claude Pro/Max, ChatGPT…), l'usage n'est pas facturé au jeton.",
    'panel.fieldProject': 'Projet',
    'panel.fieldFolder': 'Dossier',
    'panel.fieldBranch': 'Branche',
    'panel.fieldEngineVersion': 'Moteur / version',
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
    'transcript.roleAssistant': 'Assistant'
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
      "What this would cost at Anthropic/Google/OpenAI public API rates (December 2026), for reference. On a subscription (Claude Pro/Max, ChatGPT…), usage isn't billed per token.",
    'panel.fieldProject': 'Project',
    'panel.fieldFolder': 'Folder',
    'panel.fieldBranch': 'Branch',
    'panel.fieldEngineVersion': 'Engine / version',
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
    'transcript.roleAssistant': 'Assistant'
  } as Record<string, string>
}
export default panel
