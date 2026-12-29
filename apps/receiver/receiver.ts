import qrcode from 'qrcode-generator';
import { isServerMessage } from '../../packages/protocol/messages.ts';

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const status = element('status');
const invitation = element('invitation');
const canvas = element<HTMLCanvasElement>('qr');
const expiry = element('expiry');
const inviteText = element<HTMLTextAreaElement>('invite-text');
const comparison = element('comparison');
const code = element('code');
const start = element<HTMLButtonElement>('start');
const confirm = element<HTMLButtonElement>('confirm');
const reject = element<HTMLButtonElement>('reject');
const end = element<HTMLButtonElement>('end');
const play = element<HTMLButtonElement>('play');
const audio = element<HTMLAudioElement>('audio');

let socket: WebSocket | undefined;
let peer: RTCPeerConnection | undefined;
let answerPending = false;
let room: string | undefined;
let timer: number | undefined;
let sequence = 0;
let received = 0;
let phase: 'idle' | 'connecting' | 'invited' | 'compare' | 'waiting' | 'paired' = 'idle';

function clearInvitation() {
  window.clearInterval(timer);
  invitation.hidden = true;
  inviteText.value = '';
  expiry.textContent = '';
  canvas.width = 0;
}

function show(next: typeof phase, message: string) {
  phase = next;
  status.textContent = message;
  start.hidden = next !== 'idle';
  confirm.hidden = next !== 'compare';
  reject.hidden = next !== 'compare' && next !== 'waiting';
  comparison.hidden = next !== 'compare' && next !== 'waiting';
  if (comparison.hidden) code.textContent = '';
  end.hidden = next === 'idle';
}

function finish(message: string) {
  peer?.close();
  peer = undefined;
  answerPending = false;
  audio.pause();
  audio.srcObject = null;
  play.hidden = true;
  const previous = socket;
  socket = undefined;
  room = undefined;
  previous?.close();
  clearInvitation();
  show('idle', message);
}

async function offerAudio(connection: WebSocket) {
  try {
    const current = new RTCPeerConnection({ iceServers: [] });
    peer = current;
    current.addTransceiver('audio', { direction: 'recvonly' });
    current.ontrack = ({ track }) => {
      if (peer !== current || track.kind !== 'audio') return;
      audio.srcObject = new MediaStream([track]);
      play.hidden = false;
      status.textContent = 'Phone audio connected. Select Enable sound to listen.';
    };
    current.onconnectionstatechange = () => {
      if (current.connectionState === 'failed' && peer === current) {
        finish('Audio connection failed. Pair again on the same network.');
      }
    };
    await current.setLocalDescription(await current.createOffer());
    if (current.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve, reject) => {
        function done() {
          current.removeEventListener('icegatheringstatechange', changed);
          window.clearTimeout(timeout);
        }
        function changed() {
          if (current.iceGatheringState !== 'complete') return;
          done();
          resolve();
        }
        const timeout = window.setTimeout(() => { done(); reject(new Error('ICE timeout')); }, 8000);
        current.addEventListener('icegatheringstatechange', changed);
        changed();
      });
    }
    if (socket !== connection || peer !== current) return;
    const sdp = current.localDescription?.sdp;
    if (!sdp) throw new Error('Missing offer');
    answerPending = true;
    send('audio.offer', { sdp });
  } catch {
    if (socket === connection) finish('Could not prepare audio. Pair again to retry.');
  }
}

play.onclick = async () => {
  const current = peer;
  try {
    await audio.play();
    if (peer !== current) return;
    play.hidden = true;
    status.textContent = 'Phone microphone playback enabled.';
  } catch {
    if (peer === current) status.textContent = 'Chrome blocked sound. Select Enable sound to retry.';
  }
};

function send(type: string, payload: object = {}, target = room) {
  if (socket?.readyState !== WebSocket.OPEN) {
    finish('Connection closed. Create another invitation to retry.');
    return false;
  }
  socket.send(JSON.stringify({ v: 1, seq: ++sequence, type, payload, room: target }));
  return true;
}

function drawInvitation(text: string) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const size = 5;
  const margin = 4;
  canvas.width = canvas.height = (count + margin * 2) * size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) context.fillRect((col + margin) * size, (row + margin) * size, size, size);
    }
  }
}

start.onclick = () => {
  if (socket) return;
  sequence = received = 0;
  show('connecting', 'Connecting to the pairing service…');
  const url = new URL('/v1/signal', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const connection = new WebSocket(url, 'phone-talkie.web.v1');
  socket = connection;
  connection.onopen = () => { if (socket === connection) send('create'); };
  connection.onclose = connection.onerror = () => {
    if (socket === connection) finish('Connection closed. Create another invitation to retry.');
  };
  connection.onmessage = event => {
    if (socket !== connection) return;
    try {
      const message: unknown = JSON.parse(event.data);
      if (!isServerMessage(message) || message.seq <= received) throw new Error('Invalid message');
      received = message.seq;
      if (message.room !== undefined && message.type !== 'created' && message.room !== room) return;
      switch (message.type) {
        case 'ping':
          send('pong');
          break;
        case 'created': {
          if (phase !== 'connecting' || room) throw new Error('Unexpected invitation');
          room = message.room;
          const text = JSON.stringify(message.payload);
          drawInvitation(text);
          inviteText.value = text;
          invitation.hidden = false;
          show('invited', 'Scan this QR code with the Phone Talkie app.');
          const update = () => {
            const seconds = Math.max(0, Math.ceil(message.payload.exp - Date.now() / 1000));
            if (seconds === 0) {
              clearInvitation();
              status.textContent = 'Invitation expired. End pairing to create another.';
            } else {
              expiry.textContent = `Expires in ${seconds}s`;
            }
          };
          timer = window.setInterval(update, 250);
          update();
          break;
        }
        case 'paired':
          if (phase !== 'invited' || message.payload.peerLabel !== 'phone') break;
          clearInvitation();
          code.textContent = message.payload.code;
          show('compare', 'Compare this code with the one on your phone.');
          confirm.focus();
          break;
        case 'confirmed':
          if (phase !== 'waiting') throw new Error('Unexpected confirmation');
          show('paired', 'Phone paired. Tap Start on Android to connect audio.');
          void offerAudio(connection);
          end.focus();
          break;
        case 'audio.answer': {
          if (!peer || !answerPending) throw new Error('Unexpected answer');
          answerPending = false;
          void peer.setRemoteDescription({ type: 'answer', sdp: message.payload.sdp }).catch(() => {
            if (socket === connection) finish('Could not connect phone audio. Pair again to retry.');
          });
          break;
        }
        case 'end':
          finish(message.payload.reason === 'EXPIRED' ? 'Invitation expired. Create another to retry.'
            : message.payload.reason === 'REJECTED' ? 'Pairing was declined.'
            : 'Pairing ended. Create another invitation to reconnect.');
          break;
        case 'error':
          finish(message.payload.code === 'BUSY' ? 'Pairing service is busy. Try again shortly.'
            : 'Pairing could not continue. Create another invitation to retry.');
          break;
      }
    } catch {
      finish('Pairing could not continue. Create another invitation to retry.');
    }
  };
};

confirm.onclick = () => {
  if (phase === 'compare' && send('confirm')) {
    show('waiting', 'Waiting for confirmation on your phone.');
    reject.focus();
  }
};
reject.onclick = () => {
  if ((phase === 'compare' || phase === 'waiting') && send('reject')) finish('Pairing declined.');
};
end.onclick = () => {
  if (room) send('end', { reason: 'USER_ENDED' });
  finish('Pairing ended.');
};
window.addEventListener('pagehide', () => finish('Create an invitation to connect your phone.'));
