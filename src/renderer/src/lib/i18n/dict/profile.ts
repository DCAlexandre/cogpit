// ProjectProfileModal strings (universal project AI profile).
const profile = {
  fr: {
    'menu.aiProfile': 'Profil IA du projet…',
    'profile.title': 'Profil IA — {name}',
    'profile.intro':
      'Instructions et contexte par défaut, appliqués à tous les moteurs : générés dans les fichiers d’instructions du dossier (bloc géré par Cogpit, ton contenu manuel est préservé) et injectés directement pour Ollama.',
    'profile.instructions': 'Instructions universelles',
    'profile.instructionsPh': 'Ex. : Réponds en français. Ce projet est une app Electron ; lance pnpm typecheck avant de livrer…',
    'profile.context': 'Fichiers de contexte par défaut',
    'profile.contextHint': 'Référencés en @chemin dans les fichiers générés (importés nativement par Claude Code), inlinés pour Ollama.',
    'profile.addFile': 'Ajouter des fichiers…',
    'profile.removeFile': 'Retirer',
    'profile.targets': 'Fichiers générés dans le dossier',
    'profile.defaults': 'Moteur préféré pour les nouvelles conversations',
    'profile.defaultNone': 'Demander à chaque fois',
    'profile.model': 'Modèle Ollama (optionnel)',
    'profile.save': 'Enregistrer',
    'profile.cancel': 'Annuler',
    'profile.saved': 'Profil enregistré · généré : {files}',
    'profile.savedClean': 'Profil enregistré · blocs retirés : {files}',
    'profile.savedNoop': 'Profil enregistré.'
  } as Record<string, string>,
  en: {
    'menu.aiProfile': 'Project AI profile…',
    'profile.title': 'AI profile — {name}',
    'profile.intro':
      'Default instructions and context, applied to every engine: generated into the folder’s instruction files (Cogpit-managed block, your manual content is preserved) and injected directly for Ollama.',
    'profile.instructions': 'Universal instructions',
    'profile.instructionsPh': 'E.g.: Answer in French. This project is an Electron app; run pnpm typecheck before shipping…',
    'profile.context': 'Default context files',
    'profile.contextHint': 'Referenced as @path in the generated files (natively imported by Claude Code), inlined for Ollama.',
    'profile.addFile': 'Add files…',
    'profile.removeFile': 'Remove',
    'profile.targets': 'Files generated in the folder',
    'profile.defaults': 'Preferred engine for new conversations',
    'profile.defaultNone': 'Ask every time',
    'profile.model': 'Ollama model (optional)',
    'profile.save': 'Save',
    'profile.cancel': 'Cancel',
    'profile.saved': 'Profile saved · generated: {files}',
    'profile.savedClean': 'Profile saved · blocks removed: {files}',
    'profile.savedNoop': 'Profile saved.'
  } as Record<string, string>
}

export default profile
