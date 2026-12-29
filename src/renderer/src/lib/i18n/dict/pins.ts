import type { Fragment } from '../index'

/** Pinned messages (#73): the per-message pin action and the pins strip. */
const pins: Fragment = {
  fr: {
    'pins.pin': 'Épingler ce message',
    'pins.unpin': 'Désépingler ce message',
    'pins.title': 'Messages épinglés',
    'pins.show': 'Épinglés ({count})',
    'pins.jump': 'Aller au message',
    'pins.stale': 'Message introuvable (conversation modifiée)',
    'pins.remove': 'Retirer'
  },
  en: {
    'pins.pin': 'Pin this message',
    'pins.unpin': 'Unpin this message',
    'pins.title': 'Pinned messages',
    'pins.show': 'Pinned ({count})',
    'pins.jump': 'Jump to message',
    'pins.stale': 'Message not found (conversation changed)',
    'pins.remove': 'Remove'
  }
}
export default pins
