const GIVE_UP = 'you cancel, or nothing usable is heard';

export const title = 'A spoken or typed command, from your words to the agent';

/** @param {Record<string, any>} v */
export function state(v) {
  switch (v.voice) {
    case 'idle': case 'cancelled': case 'error': return 'Ready for a command';
    case 'listening': case 'processing': return 'Listening';
    case 'heard': return 'Heard, countdown running';
    case 'needs_click': return 'Held: needs your click';
    case 'editing': return 'Editing the words';
    default:
  }
  switch (v.row[0]) {
    case 'queued': return 'Sent, waiting for the Dispatcher';
    case 'seen': return 'Agent checked, about to type';
    case 'sent': return 'Typed into the agent, following';
    case 'done': return 'Done';
    case 'not_done': return v.typed[0] ? 'Agent stopped and waits for you' : 'Not done: agent was blocked, nothing typed';
    default: return 'Sent';
  }
}

export const group = v => (['idle', 'cancelled', 'error'].includes(v.voice) ? 'rest' : v.voice === 'sent' ? (v.row[0] === 'done' ? 'ok' : v.row[0] === 'not_done' ? 'stop' : 'run') : 'you');

export const colors = { rest: '#8b96a0', you: '#34c3b3', run: '#7aa2ff', ok: '#58d27f', stop: '#ff7d6e' };

/** @param {string} action @param {Record<string, any>} from @param {Record<string, any>} to */
export function step(action, from, to) {
  const pending = ['heard', 'needs_click', 'editing'].includes(from.voice);
  if (pending && (action === 'ListenStart' || action === 'Submit')) return false;
  switch (action) {
    case 'ListenStart': return 'you press the mic';
    case 'ListenStop': return 'you stop talking';
    case 'NoFinal': return GIVE_UP;
    case 'Final': return to.voice === 'idle' ? GIVE_UP : to.voice === 'needs_click' ? 'words arrive [flagged words]' : to.voice === 'sent' ? 'words arrive [immediate send is on]' : 'words arrive';
    case 'Submit': return to.voice === 'needs_click' ? 'you type it and press Enter [flagged words]' : to.voice === 'sent' ? 'you type it and press Send now' : 'you type it and press Enter';
    case 'Timer': return 'the pause runs out';
    case 'Approve': return 'you click Approve or Send now';
    case 'Cancel': return GIVE_UP;
    case 'BeginEdit': return 'you click Edit';
    case 'CommitEdit': return to.voice === 'needs_click' ? 'you save the edit [flagged words]' : to.voice === 'sent' ? 'you save the edit [immediate send is on]' : to.voice === 'idle' ? GIVE_UP : 'you save the edit';
    case 'Reset': return 'you start a new command';
    case 'Deliver': return to.row[0] === 'not_done' ? 'the Dispatcher reads the agent [it is blocked]' : 'the Dispatcher reads the agent';
    case 'Prompt': return to.row[0] === 'not_done' ? 'the agent became blocked just before [nothing typed]' : 'the Dispatcher types the prompt';
    case 'Stop': return 'the agent asks for input';
    case 'Resume': return 'you answered it, the agent goes on';
    case 'Finish': return 'the agent finishes and answers';
    default: return null;
  }
}

export const containers = {
  'Before it is sent': ['Listening', 'Heard, countdown running', 'Editing the words', 'Held: needs your click'],
  'After it is sent': ['Sent, waiting for the Dispatcher', 'Agent checked, about to type', 'Typed into the agent, following', 'Done', 'Agent stopped and waits for you', 'Not done: agent was blocked, nothing typed'],
};

export const layout = {
  'Ready for a command': [0, 1],
  'Listening': [1, 1],
  'Heard, countdown running': [2, 0],
  'Editing the words': [2, 1],
  'Held: needs your click': [2, 2],
  'Sent, waiting for the Dispatcher': [3, 1],
  'Agent checked, about to type': [4, 1],
  'Typed into the agent, following': [5, 1],
  'Done': [6, 1],
  'Agent stopped and waits for you': [5, 2],
  'Not done: agent was blocked, nothing typed': [4, 2],
};
