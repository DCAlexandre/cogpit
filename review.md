# Review code — PR #58 + chore/deps-maintenance

## Vue d'ensemble
- **Commits** : 2 (feat: 1fdeb2d, chore: 8b155e0)
- **Fichiers modifiés** : 17
- **Lignes** : +1433 / -818
- **Alignement plan** : oui

---

## Points à adresser

### 1. [HIGH] `mobile/src/lib/share.ts:33` — `handled` module-level jamais réinitialisé

`handled` est une variable de module qui passe à `true` une fois le premier intent traité.
`finishShareIntent()` appelle `SendIntent.finish()` mais ne remet jamais `handled = false`.
Tant que la JS VM reste vivante (session chaude : `onNewIntent` Android sans recréer
l'Activity), un deuxième intent `sendIntentReceived` est silencieusement ignoré — l'utilisateur
partage un second contenu et rien ne se passe.

Le cas le plus probable en pratique : l'utilisateur partage → route vers une conversation →
revient à l'appli → partage à nouveau. `handled` est encore `true` : le second partage est perdu.

Correctif : ajouter `export function resetShareHandled(): void { handled = false }` et l'appeler
dans `finishShareIntent()` juste avant `SendIntent.finish()`, ou remplacer la variable module par
un ref React passé à `onShareIntent`.

---

### 2. [HIGH] `mobile/src/lib/share.ts:55` — rejet silencieux si le fichier dépasse la limite de taille

```ts
if (!dataB64 || dataB64.length * 0.75 > MAX_SHARE_BYTES) return null
```

Quand un fichier > 20 MB est partagé, `readIntent` retourne `null`, `setShared` ne reçoit rien,
et `SendIntent.finish()` n'est jamais appelé non plus (c'est l'appelant `App.tsx` qui le call
dans `onClose`). Résultat : l'intent reste "ouvert" côté plugin, et l'utilisateur se retrouve
devant l'écran normal de l'appli sans aucun retour d'erreur.

Correctif : propager une erreur distinguable (`{ error: 'too-large' }`) ou afficher un toast
avant de retourner à l'appelant, et appeler `finishShareIntent()` dans ce chemin.

---

### 3. [HIGH] `src/main/mobile/server.ts:269` — aucune borne sur `msg.query` côté serveur

```ts
case 'search':
  conn.send({ t: 'search', query: msg.query, ids: contentSearch(msg.query) })
  return
```

Le client mobile applique `needle.length < 2` avant d'envoyer, mais le serveur fait confiance
à ce contrôle. Un téléphone (PSK valide) peut envoyer une requête d'un seul caractère ou une
chaîne de plusieurs milliers de caractères : `contentSearch` fera un `.includes(q)` sur
l'intégralité de l'index (potentiellement des centaines de MB de texte concaténé) pour chaque
caractère tapé, dans le thread Electron principal.

Correctif minimal : `if (!msg.query || msg.query.trim().length < 2) { conn.send({ t: 'search', query: msg.query, ids: [] }); return }`.

---

### 4. [HIGH] `mobile/src/App.tsx:251-256` — `tryUnlock` ne re-vérifie pas la disponibilité biométrique avant de boucler

```ts
const tryUnlock = async (): Promise<void> => {
  if (promptingRef.current) return
  promptingRef.current = true
  const ok = await biometricAuthenticate(t('lock.reason'))
  promptingRef.current = false
  if (ok) setLocked(false)
}
```

Si les biométriques sont temporairement verrouillées par l'OS (trop d'échecs consécutifs,
l'`authenticate` reject avec `LOCKOUT`), `biometricAuthenticate` retourne `false`. L'utilisateur
clique à nouveau sur "Déverrouiller", ce qui re-déclenche `authenticate` et l'OS rejette
immédiatement — boucle infinie de rejets sans issue. Il n'existe pas de chemin de sortie du
`LockScreen` autre que `tryUnlock`.

Le design "fail-open si biométrie indisponible" à l'initialisation (via `biometricAvailable()`)
ne s'applique pas ici : `biometricAvailable` est appelé une seule fois au mount, pas à chaque
tentative de déverrouillage.

Correctif : dans `tryUnlock`, si `ok === false`, appeler `biometricAvailable()` ; si elle
retourne `false`, appeler `setLocked(false)` (fail-open), cohérent avec la promesse documentée.

---

### 5. [MEDIUM] `src/main/mobile/server.ts:260` — `msg.id` non validé dans `session-update`

```ts
await setCustom(msg.id, patch)
```

`msg.id` n'est pas vérifié contre la liste des sessions connues. Un téléphone authentifié
(PSK valide) peut écrire une entrée arbitraire dans `userData/meta.json` avec n'importe quelle
clé string (ex. `"__proto__"` — pas un vrai risque de prototype pollution ici car on écrit dans
un Record normal, mais toute chaîne longue ou bizarre est acceptée et persistée).

Correctif : vérifier que `msg.id` est un id de session connu (via l'index en mémoire de
`scanAll`, ou au minimum `typeof msg.id === 'string' && msg.id.length > 0 && msg.id.length < 128`).

---

### 6. [MEDIUM] `mobile/src/App.tsx:638` — race entre `appStateChange` (async setup) et `setLocked(true)` immédiat

```ts
void (async () => {
  try {
    const { App: CapApp } = await import('@capacitor/app')
    const handle = await CapApp.addListener('appStateChange', ({ isActive }) => {
      if (promptingRef.current) return
      if (!isActive && settingsRef.current.biometricLock) setLocked(true)
      else if (isActive && lockedRef.current) void tryUnlock()
    })
    cleanup = (): void => void handle.remove()
  } catch { /* web build */ }
})()
```

L'`addListener` est asynchrone. Si l'appli passe en arrière-plan pendant le quelques millièmes
de secondes de l'import dynamique, l'événement `appStateChange` est manqué et l'appli ne se
verrouille pas. Peu probable en pratique, mais c'est un trou dans la garantie de verrouillage
annoncée dans les settings.

---

### 7. [MEDIUM] `mobile/src/App.tsx:1383` — `onContextMenu` est le seul trigger "long-press" sur Android

```tsx
onContextMenu={(e) => {
  if (onActions) { e.preventDefault(); onActions(s) }
}}
```

Sur Android WebView, `contextmenu` se déclenche bien sur un long-press (Chrome/WebView
génère l'événement). Cependant, si l'utilisateur long-presse sur une image ou un lien à
l'intérieur du `<button>`, le WebView natif peut intercepter l'événement avant React.
Plus important : il n'y a aucun feedback visuel "press-and-hold" (pas de ripple prolongé, pas
de vibration). Sur un vrai téléphone, sans découvrabilité, l'utilisateur ne saura pas que le
geste existe.

Pas un bug fonctionnel (l'API fonctionne), mais une friction UX notable sur le vecteur
principal d'accès aux actions de session.

---

### 8. [MEDIUM] `mobile/src/App.tsx:434-443` — `updateSession` optimiste n'efface pas `customTitle`

```ts
...(patch.title !== undefined ? { displayTitle: patch.title || x.title || x.id } : {}),
```

Quand `patch.title` est `null` ou `''` (effacer le titre personnalisé), la ligne calcule
`displayTitle = null || x.title || x.id`, ce qui est correct pour l'affichage. Mais le patch
envoyé au serveur est `{ title: null }`, qui se traduit côté serveur par
`patch.customTitle = null` → `setCustom` supprime le champ. La mise à jour optimiste affiche
bien le titre original : c'est cohérent.

**Problème** : si `x.title` est aussi vide (session toute récente sans titre), le fallback
`x.id` s'affiche dans la liste optimiste, ce qui est visuellement différent de ce que le
serveur retournera (il retournera aussi `x.id` via `displayTitle`). Ce n'est pas un bug à
proprement parler, mais l'incohérence `title` (mobile) → `customTitle` (PC) n'est documentée
nulle part et fragilise toute future modification du champ.

---

### 9. [NIT] `mobile/src/lib/share.ts:19-20` — constante `MAX_SHARE_BYTES` non exposée au bridgeserver

Le commentaire dit "Mirrors the chat composer's attachment cap (the bridge enforces it too)."
La valeur 20 MB est dupliquée : si elle change dans le serveur, ce fichier ne sera pas mis à
jour automatiquement. Idéalement, exporter la constante depuis `src/shared/mobile/messages.ts`
et l'importer dans les deux endroits.

---

### 10. [NIT] `package.json:104` — override `esbuild@<0.25.0` redondant

`vite@6.4.6` déclare déjà `"esbuild": "^0.25.0"` comme dépendance directe. L'override est
sans effet sur le graphe actuel. Il peut rester comme défense en profondeur mais génèrera de la
confusion lors de la prochaine mise à jour de vite.

---

### 11. [NIT] `mobile/android/app/src/main/AndroidManifest.xml:35` — `SendIntentActivity` sans `configChanges`

L'activité principale déclare `android:configChanges="orientation|keyboardHidden|..."` pour
éviter les recompositions. `SendIntentActivity` ne le fait pas : une rotation pendant le flux de
partage recrée l'Activity et peut déclencher un double intent (ou perdre l'intent en cours selon
la version du plugin). Peu probable en pratique sur une appli "pick and go" courte.

---

## Notes positives

- **Protocol sync parfait** : les deux définitions de `ClientMsg` / `ServerMsg`
  (`src/shared/mobile/messages.ts` et `mobile/src/protocol/messages.ts`) sont identiques sur les
  nouveaux types `session-update` et `search`. Pas de désynchronisation.
- **Index full-text côté PC uniquement** : `contentSearch` retourne des ids, jamais le texte
  indexé. La règle CLAUDE.md "never ship `searchText` to the renderer" est respectée — y compris
  vers le téléphone.
- **`setCustom` correctement utilisé** : le handler `session-update` lit uniquement les champs
  attendus du patch, ne touche jamais le `.jsonl`, et déclenche bien `sessions:changed` sur
  toutes les surfaces (desktop IPC + toutes les connexions mobile).
- **Fail-open biométrique au démarrage** : si `biometricAvailable()` retourne `false` à
  l'initialisation, `setLocked(false)` est appelé immédiatement — l'utilisateur n'est jamais
  bloqué à froid sur un appareil dont les biométriques ont disparu.
- **Debounce search côté mobile** : 300 ms avec cleanup, `needle.length < 2` guard, et
  anti-stale via `hits.query === needle` — implémentation soignée.
- **Override `@capacitor/cli>tar: ^6.2.1`** : la séparation entre l'override global
  `tar@<8.0.2: ^8.0.2` et l'override scopé capacitor CLI est la bonne approche pnpm pour gérer
  une incompatibilité upstream documentée.
- **`updateSession` via `connRef.current`** : pas de stale-closure — le ref est toujours à jour
  même depuis l'intérieur d'handlers d'événements figés.
