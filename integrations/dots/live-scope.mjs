// The exact scope a live Dots connection would have, prepared for the user's approval. Nothing here sends,
// connects, tunnels or schedules anything: `enabled` is a constant false, and there is no transport code in
// Relay. Turning a live connection on needs, in this order:
//   1. the user's Dots account and workspace confirmed (by the user: Relay has no access to their account);
//   2. one manual sample reviewed and sent by the user (Settings → Preview for Dots);
//   3. a restricted transport verified to carry only this payload (a status-only adapter, never Relay's API);
//   4. the user's explicit approval of every field below, as shown, including the recipient they name.
// Until all four are recorded, the blockers list says which are open.
import {dotsTaskLimit} from '../../src/content/dots-export.mjs';

export const enabled = false;

export function liveScope() {
  return {
    enabled,
    approved: null,
    recipient: {value: null, note: 'The Dot you name. Relay cannot see or verify your Dots account; you enter it when you approve.'},
    data: {
      schema: 'relay.dots-status.v1',
      fields: ['updatedAt', 'tasks[].id (task-1 … task-' + dotsTaskLimit + ', positional aliases)', 'tasks[].state', 'tasks[].executions[].agent (codex|claude)',
        'tasks[].executions[].state', 'tasks[].executions[].phase (fixed list)', 'tasks[].executions[].helpers (count)'],
      excluded: ['project and session names', 'messages, prompts and replies', 'file names and paths', 'commands', 'model names', 'costs and tokens', 'real task ids'],
      scope: 'One project you select; its newest ' + dotsTaskLimit + ' tasks.',
    },
    frequency: {proposed: 'Only when the status changes, at most once every 5 minutes, and only while Relay runs.', current: 'Never: manual copy only.'},
    transport: {state: 'unverified', proposed: 'A separate status-only adapter that serves exactly this payload, behind its own token; never Relay’s general API.',
      lead: 'OpenAI documents remote MCP servers and Secure MCP Tunnel (outbound HTTPS, tunnel identity, runtime API key). Not tested with Dots or this account.'},
    access: 'Read-only status. No commands, no files, no computer access, no task control.',
    retention: {state: 'unknown', note: 'What a Dot keeps is set by your ChatGPT account; revoking stops new updates but does not erase what was already received.'},
    revocation: ['Turn the connection off in Relay (stops the adapter at once)', 'Revoke the adapter token', 'Remove the connection in ChatGPT'],
    blockers: [
      {id: 'account', open: true, text: 'Your Dots account and workspace are not confirmed. Only you can check this.'},
      {id: 'sample', open: true, text: 'No manual sample has been reviewed and sent yet (Settings → Preview for Dots).'},
      {id: 'transport', open: true, text: 'No restricted transport has been verified. Relay contains no sending code.'},
      {id: 'approval', open: true, text: 'You have not approved this exact scope.'},
    ],
  };
}
