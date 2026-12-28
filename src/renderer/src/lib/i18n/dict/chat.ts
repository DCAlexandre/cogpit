// ChatView (desktop interactive chat mode) strings.
const chat = {
  fr: {
    'chat.notStarted': "La conversation démarrera dès que la session sera lancée.",
    'chat.empty': 'Aucun message pour le moment. Écris pour commencer.',
    'chat.thinking': '{name} réfléchit…',
    'chat.placeholder': 'Écris un message… (Entrée pour envoyer, Maj+Entrée pour un saut de ligne)',
    'chat.send': 'Envoyer',
    'chat.interrupt': 'Interrompre',
    'chat.permissionTitle': 'Claude demande à utiliser {tool}',
    'chat.allow': 'Autoriser',
    'chat.deny': 'Refuser',
    // Universal multi-engine conversations (phase 2).
    'chat.uniTitle': 'Chat multi-moteurs',
    'chat.engine': 'Moteur du prochain message',
    'chat.engineCurrent': 'Moteur actuel',
    'chat.limitBanner': '{engine} semble avoir atteint sa limite.',
    'chat.continueOn': 'Continuer sur {name}',
    'chat.dismiss': 'Ignorer',
    'menu.handoff': 'Continuer ailleurs (handoff)…',
    'menu.handoffFailed': 'Handoff impossible — vérifie le modèle Ollama dans les Réglages.',
    'connectorpick.uniEngineTitle': 'Quel moteur pour commencer ?',
    'connectorpick.uniClaudeHint': 'Session SDK — bascule possible vers un modèle local à tout moment',
    'connectorpick.uniOllamaHint': 'Modèle local — bascule possible vers Claude à tout moment',
    // Hints shown under local model names in the pickers.
    'ollamahint.code': 'Spécialisé code',
    'ollamahint.small': 'Léger et rapide — questions simples',
    'ollamahint.medium': 'Équilibré — usage courant',
    'ollamahint.large': 'Lourd — besoins complexes',
    'ollamahint.unknown': 'Modèle local'
  },
  en: {
    'chat.notStarted': 'The conversation starts once the session is running.',
    'chat.empty': 'No messages yet. Type to get started.',
    'chat.thinking': '{name} is thinking…',
    'chat.placeholder': 'Type a message… (Enter to send, Shift+Enter for a new line)',
    'chat.send': 'Send',
    'chat.interrupt': 'Interrupt',
    'chat.permissionTitle': 'Claude wants to use {tool}',
    'chat.allow': 'Allow',
    'chat.deny': 'Deny',
    // Universal multi-engine conversations (phase 2).
    'chat.uniTitle': 'Multi-engine chat',
    'chat.engine': 'Engine for the next message',
    'chat.engineCurrent': 'Current engine',
    'chat.limitBanner': '{engine} seems to have hit its limit.',
    'chat.continueOn': 'Continue on {name}',
    'chat.dismiss': 'Dismiss',
    'menu.handoff': 'Continue elsewhere (handoff)…',
    'menu.handoffFailed': 'Handoff failed — check the Ollama model in Settings.',
    'connectorpick.uniEngineTitle': 'Which engine to start with?',
    'connectorpick.uniClaudeHint': 'SDK session — switch to a local model anytime',
    'connectorpick.uniOllamaHint': 'Local model — switch to Claude anytime',
    // Hints shown under local model names in the pickers.
    'ollamahint.code': 'Code-focused',
    'ollamahint.small': 'Light and fast — simple questions',
    'ollamahint.medium': 'Balanced — everyday use',
    'ollamahint.large': 'Heavy — complex needs',
    'ollamahint.unknown': 'Local model'
  }
}
export default chat
