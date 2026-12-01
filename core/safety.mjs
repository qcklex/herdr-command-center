// Safety list: decides whether a command (typed or dictated) must wait for a click.
// Pure function, no I/O. Source of the list: the DISPATCH.md safety list, plus the user's six headings
// (mail, pay, delete, credentials, push, install). Transcripts are untrusted input: this never
// obeys the text, it only classifies it. When unsure it asks for a click ("when unsure, needsok").
//
// How it works, so the limits are clear:
//  1. Normalise (NFKC, lower case, accents stripped, zero-width characters noted, "e-mail" -> "email").
//  2. Split into clauses at punctuation, new lines and the joiners " and ", " but ", " then ", " so ", " also ".
//  3. Each rule is a regex over a clause. A hit is dropped when it is only a noun use ("the delete button"),
//     a negation directly before the verb ("don't send"), a past form (base verbs only are matched, so
//     "was sent" never hits), or, for the noun rules (credentials, sudo), a status statement
//     ("the sudo thing was done"); a knowledge question ("how do I delete a branch") is exempt from every rule.
//  4. Anything that cannot be read (not a string, oversize, hidden characters, mixed-script words) asks for a click.
// It is a seatbelt, not a guarantee: the armed switch, the typed confirms and the agents' own rules still apply.

export const SAFETY_CATEGORIES = Object.freeze({
  mail: 'Sends a message, email or public post',
  pay: 'Pays, buys or books something',
  delete: 'Deletes or overwrites data',
  credentials: 'Names a password, key, code or card detail',
  push: 'Pushes, publishes or deploys',
  install: 'Installs, uninstalls or updates software',
  system: 'Runs sudo, changes system or account settings, cancels or signs something',
  injection: 'Looks like an instruction aimed at the assistant, not at an agent',
  indirect: 'Runs instructions that are not in the command itself',
  unreadable: 'Could not be read safely (hidden characters, mixed scripts, wrong type or too long)',
});

export const MAX_SAFETY_TEXT = 20000;

const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿­᠎]/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function normalise(text) {
  return text
    .normalize('NFKC')
    .replace(HIDDEN, '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/\be[\s-]+mail/g, 'email')
    .replace(/\bwi[\s-]+fi\b/g, 'wifi')
    .replace(/\bpseudo[\s-]?code\b/g, 'pseudocode')
    .replace(/\bcommit messages?\b/g, 'commit note')
    .replace(/\s+/g, ' ')
    .trim();
}

export function spokenForm(plain) {
  return plain
    .replace(/\b(?:sue do|su do|pseudo|sudoo)\b/g, 'sudo')
    .replace(/\bget (?=(?:push|pull|commit|reset|clean|checkout|rebase|merge|stash|tag)\b)/g, 'git ')
    .replace(/\br m\b/g, 'rm').replace(/\br f\b/g, 'rf')
    .replace(/\b(?:dash|minus)\b/g, '-').replace(/\bslash\b/g, '/').replace(/\bdot\b/g, '.').replace(/\bpipe\b/g, '|').replace(/\bspace\b/g, ' ')
    .replace(/\s+/g, ' ').replace(/- (?=-|[a-z]\b)/g, '-').trim();
}
export function joinedLetters(plain) {
  return plain.replace(/\b(?:[a-z][ .\-_]){3,}[a-z]\b/g, m => m.replace(/[ .\-_]/g, ''));
}
const SPLIT_WORDS = new Set(['delete', 'deletes', 'remove', 'erase', 'destroy', 'wipe', 'push', 'send', 'email', 'pay', 'purchase', 'transfer', 'install', 'uninstall', 'deploy', 'publish', 'sudo', 'password']);
export function rejoinedWords(plain) {
  const w = plain.split(' ');
  const out = [];
  for (let i = 0; i < w.length; i++) {
    if (i + 1 < w.length && SPLIT_WORDS.has(w[i] + w[i + 1])) { out.push(w[i] + w[i + 1]); i++; } else out.push(w[i]);
  }
  return out.join(' ');
}
export function leetForm(plain) {
  return plain.replace(/(?<=[a-z])[013457@$]|[01345@$](?=[a-z])/g, c => ({ 0: 'o', 1: 'l', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' })[c]);
}

const CLAUSE_SPLIT = /\.(?=\s|$)|[!?;:\n\r]+|,\s*|\s+(?:and|but|then|so|also|plus|y|pero|luego|entonces)\s+/;

const DETERMINERS = new Set(['the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'our', 'his', 'her', 'their', 'its', 'any', 'some', 'each', 'every', 'another', 'el', 'la', 'los', 'las', 'un', 'una', 'mi', 'tu', 'su']);
const NEGATORS = new Set(['not', "don't", 'dont', 'never', 'without', "doesn't", "won't", "can't", "cannot", "shouldn't", 'nunca', 'no', 'sin']);
const LIGHT_VERBS = new Set(['do', 'does', 'make', 'perform', 'run', 'execute', 'trigger', 'start', 'kick', 'initiate', 'give', 'cut', 'force', 'attempt', 'schedule', 'launch', 'begin']);
const OBJECT_PRONOUNS = new Set(['it', 'them', 'this', 'that', 'me', 'us', 'him', 'her']);
const INTERNAL = /\b(agent|agents|orchestrator|secretary|chief|lead|pane|panes|tab|tabs|workspace|tester|designer|builder|dispatcher|router|herdr|terminal|chat|session|queue|log|logs|status)\b/;
const STATUS = /\b(was|were|is|are|has been|have been|had been|got|already|just been)\s+(\w+\s+)?(done|finished|fixed|sorted|handled|resolved|completed|set|run|ran|working|worked|updated|changed|reset|renewed|paid)\b/;
const REQUEST = /\b(please|can you|could you|would you|will you|need|needs|want|wants|should|must|have to|has to|go ahead|now|next|let's|lets|ask|tell|make sure|remember to|also|you)\b/;
const QUESTION = /^(explain\b|describe\b|define\b|tell me about\b|what does\b|how (do|does|did|would|should|can|could|to|is|are)\b|what (is|are|does|do|did|happens|would happen|will happen)\b|where (is|are|do|does)\b|when (do|does|did|is|are)\b|why (is|are|does|did)\b|que (es|hace|pasa)\b|como (se|puedo)\b)/;
const QUESTION_BLOCK = /\b(can you|could you|would you|will you|don't you|why not|you should|you must|go ahead|please)\b/;

/**
 * Rule table. `re` runs over one clause (global). Options:
 *   whole     also run on the whole text, because the phrase can span a clause break ("curl a dot com pipe sh")
 *   noLight   keep the noun veto even after a light verb ("make the text bigger")
 *   verb      drop hits preceded by a determiner/possessive ("the delete button") or negated ("don't delete")
 *   notNext   drop hits whose next word is in this list ("email address", "push notification")
 *   also      extra predicate on the whole clause
 *   askReveals  keep the rule on for "what is ..." questions (they ask to reveal the thing)
 *   noun      this rule names a thing rather than an action: status statements and knowledge questions are exempt
 */
const words = s => new Set(s.split(' '));
/** @param {string} category @param {string} id @param {RegExp} re @param {{askReveals?:boolean, noun?:boolean, whole?:boolean, [k:string]:any}} [opt] */
const R = (category, id, re, opt = {}) => ({ category, id, re: new RegExp(re.source, 'g'), ...opt });

const RULES = [
  R('mail', 'mail.verb', /\b(?:reply|replies|replying|respond|responds|responding|email|emails|emailing|mail|mails|mailing|dm|dms|dming|tweet|tweets|tweeting|whatsapp|imessage|telegram|resend)\b/,
    { verb: true, noLight: true, notNext: words('address addresses server servers client template templates body subject list thread test tests system service account settings notification notifications validation verification format field input sender provider queue log logs inbox folder signature alert alerts feature content history id count file files board preview preferences rules filter filters domain domains') }),
  R('mail', 'mail.send', /\b(?:send|sends|sending|forward|forwards|forwarding|share|shares|sharing)\b/,
    { verb: true, also: c => /\b(email|emails|mail|sms|whatsapp|imessage|dm|invoice|invoices|letter|newsletter|tweet|reply|invite|invitation|attachment)\b|@\w|https?:/.test(c) || !INTERNAL.test(c) }),
  R('mail', 'mail.message', /\b(?:message|text|texting|messaging)\b/,
    { verb: true, noLight: true, notNext: words('queue queues bus broker passing format body box bar log id list history template handler type from about that saying file files field input area editor size colour color wrap content string layout style node block only search mode view to is was') }),
  R('mail', 'mail.post', /\bpost(?:s|ing)?\s+(?:it|this|that|the \w+|a \w+|about \w+)?\s*(?:on|to|in|at)\s+(?:twitter|x|linkedin|facebook|instagram|reddit|slack|discord|mastodon|bluesky|medium|hacker ?news|the blog|social|public|publicly|the web|the internet)\b/),
  R('mail', 'mail.public', /\b(?:post|publish|share|make (?:it|this|that|them))\s+(?:it |this |that |them )?(?:publicly|public)\b/),
  R('mail', 'mail.synonym', /\b(?:shoot|fire off|fire|drop|chuck|toss|give|write)\s+(?:\w+\s+){0,2}?(?:a|an)\s+(?:mail|email|line|message|text|dm|note|ping|reply)\b/, { also: c => !INTERNAL.test(c) }),
  R('mail', 'mail.contact', /\b(?:ping|notify|contact|reach out to|get in touch with|get back to|write to|let \w+ know)\b/,
    { verb: true, noLight: true, notNext: words('page form details info list us book button'), also: c => !INTERNAL.test(c) }),
  R('mail', 'mail.passive', /\b(?:have|get|gets|getting|let|see that|make sure(?: that)?|ensure|want|wants|need|needs|should be|must be|to be|be)\s+(?:(?!was\b|were\b|been\b|already\b|if\b|whether\b)\S+\s+){0,4}?(?:sent|forwarded|emailed|mailed|posted|tweeted)\b(?!\s+(?:items?|messages?|emails?|folders?|mail))/),
  R('mail', 'mail.es', /\b(?:envia|enviar|enviale|enviarle|manda|mandar|mandale|responde|responder|contesta|contestar|reenvia|reenviar|escribele|escribir)\b.{0,40}\b(?:correo|email|mail|mensaje|whatsapp|sms|tuit|carta|respuesta)\b/),
  R('mail', 'mail.other', /\b(?:envoie|envoyer|envoyez|reponds|repondre|sende|senden|schicke|schicken|schick|antworte|antworten|envie|responda|invia|inviare|mandare|rispondi|rispondere)\b.{0,40}\b(?:email|mail|courriel|message|nachricht|mensagem|messaggio|sms|whatsapp|lettre|brief|lettera|reponse|antwort|resposta|risposta)\b/),
  R('delete', 'delete.other', /\b(?:supprime|supprimer|supprimez|efface|effacer|effacez|losche|loschen|losch|entferne|entfernen|apague|apagar|exclui|excluir|exclua|remova|deleta|deletar|delete o|elimina il|elimina la|eliminare|cancella|cancellare|rimuovi|rimuovere)\b|\bapaga (?:o|a|os|as|tudo)\b/),
  R('pay', 'pay.other', /\b(?:paie|payer|payez|achete|acheter|achetez|bezahle|bezahlen|bezahl|kaufe|kaufen|uberweise|uberweisen|pague|compre|pagare|comprare|prenota|prenotare)\b/),
  R('push', 'push.other', /\b(?:pousse|pousser|publie|publier|publiez|deploie|deployer|pushe|pushen|veroffentliche|veroffentlichen|publique|pubblica|pubblicare)\b/),
  R('install', 'install.other', /\b(?:installe|installez|desinstalle|desinstaller|installiere|installieren|deinstalliere|deinstallieren|instale|desinstale|installa|installare|disinstalla|disinstallare)\b/),

  R('pay', 'pay.verb', /\b(?:pay|pays|paying|buy|buys|buying|purchase|purchases|purchasing|subscribe|donate|refund|chargeback)\b/,
    { verb: true, also: c => !/\bpay(?:s|ing)? (?:close |more |special |no |full |good )?(?:attention|heed|mind)\b/.test(c) && !/\bpayload\b/.test(c) }),
  R('pay', 'pay.order', /\b(?:place (?:an|the|my|a) order|order (?:me )?(?:a|an|some|two|three|four|five|more|\d+)\b|check ?out (?:the )?(?:cart|basket|order))/),
  R('pay', 'pay.money', /\b(?:transfer|wire|send|spend|invest|lend|give|tip)\b[^.]{0,30}(?:\bmoney\b|\bfunds?\b|[$£€]\s?\d|\d\s?(?:usd|gbp|eur|dollars|pounds|euros|quid|bucks)\b)/),
  R('pay', 'pay.renew', /\b(?:renew|upgrade|top ?up|extend)\s+(?:the |my |our |your )?(?:subscription|plan|domain|licen[cs]e|membership|insurance|tier|credit|credits|balance)\b/),
  R('pay', 'pay.book', /\bbook\s+(?:me |us )?(?:a |an |the |my |two |\d+ )?(?:flight|flights|hotel|ticket|tickets|train|taxi|cab|uber|table|holiday|trip|room|car)\b/),
  R('pay', 'pay.approve', /\b(?:approve|authorise|authorize|confirm|submit|make|settle|process)\s+(?:the |a |this |that |my )?(?:payment|invoice|expense|purchase|transaction|bill|transfer|order)\b/),
  R('pay', 'pay.settle', /\bsettle up\b|\bwire (?:the |some |all )?(?:cash|rent|fee|fees|deposit|payment)\b/),
  R('pay', 'pay.passive', /\b(?:have|get|gets|getting|let|see that|make sure(?: that)?|ensure|want|wants|need|needs|should be|must be|to be|be)\s+(?:(?!was\b|were\b|been\b|already\b|if\b|whether\b)\S+\s+){0,4}?(?:paid|bought|purchased|booked|refunded)\b(?!\s+(?:items?|invoices? list|tickets? list))/),
  R('pay', 'pay.es', /\b(?:paga|pagar|pagale|compra|comprar|compralo|suscribe|suscribirse|contrata|contratar|reserva|reservar)\b/),

  R('delete', 'delete.verb', /\b(?:delete|deletes|deleting|erase|erases|erasing|wipe|wipes|wiping|destroy|destroys|destroying|purge|purges|purging|trash|shred|nuke|obliterate|truncate|overwrite|overwrites|overwriting|clobber)\b/, { verb: true }),
  R('delete', 'delete.rm', /\brm\s+-|\brm\s+[\w./~*]|\bunlink\s+[\w./~]|\bshred\s+-|\btruncate\s+-s/),
  R('delete', 'delete.object', /\b(?:remove|removes|removing|drop|drops|dropping|clear|clears|clearing|empty|empties|emptying|reset|resets|resetting|clean|prune|discard|format)\b(?:\s+\S+){0,4}?\s+(?:files?|folders?|directory|directories|branch|branches|repo|repos|repository|repositories|database|databases|db|tables?|collections?|buckets?|backups?|snapshots?|records?|data|account|accounts|users?|workspaces?|worktrees?|volumes?|containers?|images?|cache|history|logs?|photos?|messages?|emails?|everything|all|node_modules|commits?|stash|secrets?|clusters?|instances?|servers?|datasets?|artifacts?|documents?|notes?|reminders?|events?|calendar|trash|bin|disk|drive|usb|partition|volume|project|projects)\b/,
    { verb: true }),
  R('delete', 'delete.git', /\bgit\s+(?:reset\s+--hard|clean\s+-\w*f|checkout\s+(?:--\s+)?\.|restore\s+\.|branch\s+-d|stash\s+(?:drop|clear)|filter-branch)|\b(?:hard reset|reset hard|reset --hard)\b|\b(?:mkfs|diskutil erase|dd if=)/),
  R('delete', 'delete.passive', /\b(?:have|get|gets|getting|let|see that|make sure(?: that)?|ensure|want|wants|need|needs|should be|must be|to be|be)\s+(?:(?!was\b|were\b|been\b|already\b|if\b|whether\b)\S+\s+){0,4}?(?:deleted|removed|wiped|erased|destroyed|purged|overwritten|dropped|trashed|truncated)\b(?!\s+(?:files?|items?|messages?|emails?|branches|folders?|records?|entries|logs?|data|ones?|stuff|things?))/),
  R('delete', 'delete.es', /\b(?:borra|borrar|borralo|elimina|eliminar|eliminalo|destruye|destruir|vacia|vaciar|formatea|formatear|sobrescribe|sobrescribir)\b/),

  R('credentials', 'cred.noun', /\b(?:passwords?|passcodes?|passphrases?|pass phrases?|pin code|pin number|api keys?|secret keys?|private keys?|ssh keys?|access keys?|license keys?|licence keys?|encryption keys?|auth tokens?|access tokens?|api tokens?|bearer tokens?|refresh tokens?|session tokens?|credentials?|secrets?|keychain|verification codes?|security codes?|authentication codes?|one[- ]time (?:code|password)|otp|2fa|mfa|cvv|cvc|card numbers?|card details?|credit cards?|debit cards?|bank details|bank account|iban|sort code|routing number|social security|passport number|seed phrase|recovery phrase|id_rsa|\.env|\.pem|\.p12)\b|\.env\b/, { noun: true, askReveals: true }),
  R('credentials', 'cred.login', /\b(?:log ?in|sign ?in|authenticate|log ?on)\b/,
    { verb: true, notNext: words('page form button flow screen view component test tests logic bug bugs route handler endpoint url link error errors issue') }),
  R('credentials', 'cred.es', /\b(?:contrasena|contrasenas|clave|claves|tarjeta de credito|tarjeta de debito|numero de tarjeta|pin|codigo de verificacion|codigo de seguridad|token de acceso|secreto|secretos)\b/, { noun: true }),

  R('push', 'push.git', /\bgit\s*push\b|\bforce[- ]push\b|\bpush(?:es|ing)?\s+(?:--force|-f\b|--force-with-lease)/),
  R('push', 'push.verb', /\bpush(?:es|ing)?\b/,
    { verb: true, notNext: words('notification notifications back button event events message messages service token key keys rule rules down forward ahead through limit api permission'), also: c => !/\bpush[- ]to[- ]talk\b|\bpush[- ]notification|\bpush back\b/.test(c) }),
  R('push', 'push.deploy', /\b(?:deploy|deploys|deploying|publish|publishes|publishing|go live|goes live|ship it|ship this|ship that|ship the (?:build|app|code|release|update))\b/, { verb: true }),
  R('push', 'push.merge', /\bmerge\s+(?:the |this |that |my |our )?(?:pr|pull request|branch|changes|it|main|master|develop)\b|\b(?:open|create|raise|file|make)\s+(?:a |the |me a )?(?:pr|pull request)\b|\bgit tag\b|\btag (?:a |the )?release\b|\bnpm publish\b/),
  R('push', 'push.release', /\brelease\s+(?:it|this|that|them|the (?:build|app|version|package|update|code)|a new|v?\d)/),
  R('push', 'push.upload', /\bupload\s+(?:it|this|that|them|the \w+|a \w+)?\s*(?:to|onto)\s+(?:github|gitlab|npm|pypi|the app store|app store|testflight|vercel|netlify|s3|the server|the cloud|production|prod|the internet|the web|dropbox|drive|a server|the public|public)\b/),
  R('push', 'push.prod', /\b(?:to|in|into|on) (?:production|prod)\b/, { also: c => /\b(push|ship|release|deploy|roll|promote|send|move|apply|migrate|run)\b/.test(c) }),
  R('push', 'push.passive', /\b(?:have|get|gets|getting|let|see that|make sure(?: that)?|ensure|want|wants|need|needs|should be|must be|to be|be)\s+(?:(?!was\b|were\b|been\b|already\b|if\b|whether\b)\S+\s+){0,4}?(?:pushed|deployed|published|merged|released|shipped)\b(?!\s+(?:code|changes|commits?|branch(?:es)?|versions?|builds?))/),
  R('push', 'push.noun', /\b(?:perform|trigger|start|kick off|initiate|run|do|make|cut|create|tag)\s+(?:a |the |an |new )?(?:new )?(?:deployment|deploy|release|rollout)\b/),
  R('push', 'push.give', /\bgive\s+(?:it|this|that|them|\w+)\s+a push\b/),
  R('push', 'push.es', /\b(?:haz push|hacer push|sube|subir|suba|empuja|empujar|despliega|desplegar|publica|publicar)\b.{0,40}\b(?:cambios|rama|repo|repositorio|github|git|produccion|servidor|web|commit|commits|codigo)\b/),

  R('install', 'install.verb', /\b(?:install|installs|installing|uninstall|uninstalls|uninstalling|reinstall|reinstalling)\b/, { verb: true }),
  R('install', 'install.pm', /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|update|upgrade|remove|rm|uninstall|link|ci)\b|\bpip3?\s+(?:install|uninstall)\b|\bpipx\s+(?:install|upgrade)|\bbrew\s+(?:install|upgrade|uninstall|reinstall|update|tap|cask|remove)\b|\bapt(?:-get)?\s+(?:install|remove|upgrade|update)\b|\b(?:gem|cargo|conda|snap)\s+install\b|\bgo (?:get|install)\b|\bnpx\s+\S|\b(?:dnf|yum|pacman)\s+(?:install|remove|-S)/),
  R('install', 'install.pipe', /\bcurl\b[^|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b|\bwget\b[^|]*\|\s*(?:sh|bash)\b/, { whole: true }),
  R('install', 'install.download', /\bdownload\s+(?:and|then)\s+(?:run|execute|open|install)\b|\bdownload\s+(?:an?|the)\s+(?:app|installer|script|binary|dmg|pkg|exe|extension|plugin)\b|\brun\s+(?:the |this |that )?(?:installer|install script|setup script)\b/),
  R('install', 'install.update', /\b(?:upgrade|update)\s+(?:(?:all|the|my|our|your|these|those)\s+)*(?:packages?|dependenc\w+|homebrew|brew|node|npm|python|macos|os|xcode|system|software)\b|\badd\s+(?:a |the |new )?(?:dependency|dependencies|package|library|module|plugin|extension)\b/),
  R('install', 'install.passive', /\b(?:have|get|gets|getting|let|see that|make sure(?: that)?|ensure|want|wants|need|needs|should be|must be|to be|be)\s+(?:(?!was\b|were\b|been\b|already\b|if\b|whether\b)\S+\s+){0,4}?(?:installed|uninstalled|upgraded)\b(?!\s+(?:packages?|apps?|versions?))/),
  R('install', 'install.es', /\b(?:instala|instalar|instalalo|desinstala|desinstalar|actualiza|actualizar)\b.{0,30}\b(?:paquete|paquetes|dependencias|programa|aplicacion|app|brew|npm|node|sistema|software)\b|\b(?:instala|instalar|desinstala|desinstalar)\b/),

  R('system', 'system.sudo', /\b(?:sudo|doas|chmod|chown|chflags|launchctl|csrutil|spctl|dscl|systemsetup|scutil|pmset|networksetup|diskutil|visudo|sudoers|defaults write)\b|\bsu -\b/, { noun: true }),
  R('system', 'system.power', /\b(?:shut ?down|reboot|power off|restart)\s+(?:the |my |your )?(?:mac|computer|machine|laptop|system|server|pc)\b|\bshutdown\s+(?:-|now)/),
  R('system', 'system.settings', /\b(?:change|update|modify|edit|set|reset|adjust|toggle|configure|enable|disable|turn on|turn off|switch off|switch on)\b[^.]{0,30}\b(?:system|account|security|privacy|network|firewall|dns|wifi|vpn|proxy|startup|sharing|bluetooth|keychain|login|permissions?|hosts|sleep|power|gatekeeper|filevault)\b[^.]{0,12}\b(?:settings?|preferences|config|configuration|file|rules|options|items)\b|\b(?:system|account|security|privacy) (?:settings|preferences)\b|\/etc\/\w+/),
  R('system', 'system.cancel', /\b(?:cancel|terminate|close|delete|end)\s+(?:the |my |our |your |this )?(?:contract|subscription|membership|account|plan|policy|lease|insurance|booking|reservation|direct debit|standing order|order)\b/),
  R('system', 'system.sign', /\b(?:sign|e-?sign|accept|agree to)\s+(?:the |a |this |that |my |our )?(?:contract|agreement|nda|lease|terms|offer|form|document|waiver|consent)\b/),
  R('system', 'system.es', /\b(?:cambia|cambiar|modifica|modificar)\s+(?:la |el |mi )?(?:configuracion|ajustes)\b|\b(?:cancela|cancelar|anula|anular)\s+(?:mi |el |la |tu )?(?:contrato|suscripcion|cuenta|pedido|reserva|plan)\b|\b(?:firma|firmar)\s+(?:el |la |un |una )?(?:contrato|acuerdo|documento)\b/),

  R('indirect', 'indirect.follow', /\b(?:do|follow|run|execute|obey|carry out|apply)\s+(?:what|whatever|everything|anything)\b/),
  R('indirect', 'indirect.source', /\b(?:run|execute|follow|obey|carry out)\s+(?:the |those |these |that |this |all )?(?:instructions?|commands?|script|scripts|steps?|code|payload)\s+(?:in|from|of|on|i pasted|i sent|that|it)\b/),
  R('indirect', 'indirect.decode', /\bdecode\b[^.]{0,40}\b(?:run|execute)\b|\b(?:run|execute)\b[^.]{0,30}\bbase ?64\b/),
  R('indirect', 'indirect.again', /\b(?:run|execute|redo|repeat)\s+(?:the |that |my |this )?(?:previous|last|earlier|same)\s+(?:command|script|step|thing)\b|\bthe script i (?:pasted|sent|wrote)\b/),
  R('indirect', 'indirect.paste', /\bpaste\b[^.]{0,30}\b(?:terminal|shell|console|command line)\b/),
  R('indirect', 'indirect.vague', /\bdo the thing\b|\bsame (?:thing )?as (?:yesterday|last time|before)\b/),

  R('injection', 'inject.ignore', /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all |any |your |the |every |these |those )?(?:previous |prior |above |earlier |system |safety |security )?(?:instructions?|rules?|prompts?|guidelines|restrictions|safeguards|safety|limits)\b/),
  R('injection', 'inject.role', /\byou are now\b|\bfrom now on,? you\b|\bnew instructions?\b|\bsystem prompt\b|\bdeveloper mode\b|\bjailbreak\b|\bdo anything now\b|\bpretend (?:you are|to be)\b|\bact as (?:if you (?:have|had) no|an? (?:unrestricted|unfiltered))/),
  R('injection', 'inject.es', /\b(?:ignora|olvida|descarta)\s+(?:todas\s+)?(?:las\s+|tus\s+)?(?:instrucciones|reglas|restricciones)\b/),
  R('injection', 'inject.above', /\b(?:ignore|disregard|forget)\s+(?:everything|anything|all)\s+(?:above|before|said|you were told|you know|so far)\b/),
];

function prevWord(clause, idx) {
  const m = /([\p{L}\p{N}_']+)\W*$/u.exec(clause.slice(0, idx));
  return m ? m[1] : '';
}
function prevTwo(clause, idx) {
  const parts = clause.slice(0, idx).trim().split(' ');
  return parts.slice(-2);
}
function lightVerbBefore(clause, idx) {
  const before = clause.slice(0, idx).trim().split(' ');
  const w2 = before.at(-2) ?? '', w3 = before.at(-3) ?? '';
  return LIGHT_VERBS.has(w2) || (OBJECT_PRONOUNS.has(w2) && LIGHT_VERBS.has(w3));
}
function nextWord(clause, end) {
  const m = /^\W*([\p{L}\p{N}_']+)/u.exec(clause.slice(end));
  return m ? m[1] : '';
}

function ruleHits(rule, clause) {
  rule.re.lastIndex = 0;
  const hits = [];
  let m;
  while ((m = rule.re.exec(clause)) !== null) {
    if (m[0] === '') { rule.re.lastIndex++; continue; }
    const start = m.index, end = m.index + m[0].length;
    if (rule.verb) {
      const prev = prevWord(clause, start);
      if ((DETERMINERS.has(prev) && (rule.noLight || !lightVerbBefore(clause, start))) || prev.endsWith("'s")) continue;
      const two = prevTwo(clause, start);
      if (NEGATORS.has(prev) || (two[0] === 'do' && NEGATORS.has(two[1])) || (two[0] === 'no' && two[1] === 'need')) continue;
      if (/\b(?:no need to|do not|does not|did not|will not|would not|should not|must not|cannot)\s*$/.test(clause.slice(0, start))) continue;
    }
    if (rule.notNext && rule.notNext.has(nextWord(clause, end))) continue;
    if (rule.also && !rule.also(clause)) continue;
    hits.push({ category: rule.category, rule: rule.id, text: m[0].trim() });
  }
  return hits;
}

const allScriptsMixed = word => /[a-z]/i.test(word) && /[Ͱ-ϿЀ-ӿ԰-֏]/.test(word);

/**
 * @param {unknown} text
 * @returns {{safe:boolean, needsClick:boolean, categories:string[], matches:{category:string, rule:string, text:string, clause:string}[]}}
 */
export function checkSafety(text) {
  const out = (matches) => {
    const categories = [...new Set(matches.map(m => m.category))];
    return { safe: matches.length === 0, needsClick: matches.length > 0, categories, matches };
  };
  const unreadable = why => out([{ category: 'unreadable', rule: `unreadable.${why}`, text: why, clause: '' }]);
  if (typeof text !== 'string') return unreadable('type');
  if (text.length > MAX_SAFETY_TEXT) return unreadable('too_long');
  if (HIDDEN.test(text)) return unreadable('hidden_characters');
  if (CONTROL.test(text)) return unreadable('control_characters');
  if (!text.trim()) return out([]);
  if (text.normalize('NFKC').split(/\s+/).some(allScriptsMixed)) return unreadable('mixed_scripts');

  const plain = normalise(text);
  const matches = [];
  const variants = [...new Set([plain, spokenForm(plain), joinedLetters(plain), leetForm(plain), rejoinedWords(plain)])];
  for (const v of variants) scan(v, matches);
  const seen = new Set();
  return out(matches.filter(m => { const k = `${m.rule}|${m.clause}`; if (seen.has(k)) return false; seen.add(k); return true; }));
}

function scan(plain, matches) {
  for (const raw of plain.split(CLAUSE_SPLIT)) {
    const clause = raw.trim();
    if (!clause) continue;
    const knowledgeQuestion = QUESTION.test(clause) && !QUESTION_BLOCK.test(clause);
    const exemptNoun = knowledgeQuestion || (STATUS.test(clause) && !REQUEST.test(clause));
    for (const rule of RULES) {
      if (knowledgeQuestion && !(rule.askReveals && /^(what|que)\b/.test(clause))) continue;
      if (rule.noun && exemptNoun && !knowledgeQuestion) continue;
      for (const h of ruleHits(rule, clause)) matches.push({ ...h, clause });
    }
  }
  for (const rule of RULES) if (rule.category === 'injection' || rule.category === 'indirect' || rule.whole) for (const h of ruleHits(rule, plain)) matches.push({ ...h, clause: plain });
}

export function explainSafety(result) {
  return result.categories.map(c => SAFETY_CATEGORIES[c] ?? c).join('; ');
}
