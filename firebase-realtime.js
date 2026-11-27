import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js';
import { getAuth, signInAnonymously } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import {
  getDatabase, ref, get, set, update, remove, push, onValue, onChildAdded, runTransaction,
  onDisconnect, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-database.js';

const firebaseConfig = window.ROVE_CONFIG?.firebase;
const configured = firebaseConfig && ['apiKey','authDomain','databaseURL','projectId','appId'].every(k => firebaseConfig[k]);
if (configured) initialize().catch(error => reportError(error));

let auth, db, uid, roomCode, stopRoomData, stopParticipants, stopVotes, stopRoles, micStream;
const peers = new Map();
const roomRef = (code, tail='') => ref(db, `rooms/${code}${tail ? `/${tail}` : ''}`);
const pairPath = peerId => {
  const first = uid < peerId ? uid : peerId;
  const second = uid < peerId ? peerId : uid;
  return `rooms/${roomCode}/calls/${first}_${second}`;
};

async function initialize() {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
  const credential = await signInAnonymously(auth);
  uid = credential.user.uid;
  window.roveBackend = {
    uid,
    createRoom,
    joinRoom,
    subscribeRoom,
    publishRoom,
    updateLocation,
    updateProfile,
    setCoLeader,
    voteIdea,
    startTalking,
    stopTalking,
    leaveRoom
  };
  window.dispatchEvent(new CustomEvent('rove-firebase-ready'));
}

function reportError(error) {
  console.error('Rove Firebase setup:', error);
  window.dispatchEvent(new CustomEvent('rove-firebase-error', { detail: error }));
}

function participantValue(profile, role='Rider') {
  return {
    uid,
    name: profile.name || 'Rider',
    initial: (profile.name || 'R').trim().charAt(0).toUpperCase(),
    role,
    color: profile.color || '#6f9075',
    joinedAt: serverTimestamp()
  };
}

async function createRoom(code, state, profile) {
  const initial = participantValue(profile, 'Host');
  await set(roomRef(code), {
    data: { ...state, leaderUid: uid, coLeaders: {} },
    participants: { [uid]: initial },
    roles: {}
  });
  await onDisconnect(roomRef(code, `participants/${uid}`)).remove();
  roomCode = code;
  return initial;
}

async function joinRoom(code, profile) {
  const snapshot = await get(roomRef(code, 'data'));
  if (!snapshot.exists()) throw new Error('No shared ride exists for that room code.');
  const initial = participantValue(profile);
  await set(roomRef(code, `participants/${uid}`), initial);
  await onDisconnect(roomRef(code, `participants/${uid}`)).remove();
  roomCode = code;
  return snapshot.val();
}

function subscribeRoom(code, onState, onRiders, onVotes) {
  roomCode = code;
  stopRoomData?.();
  stopParticipants?.();
  stopRoles?.();
  let currentRoles = {};
  stopRoomData = onValue(roomRef(code, 'data'), snapshot => {
    if (snapshot.exists()) onState(snapshot.val());
  }, reportError);
  stopParticipants = onValue(roomRef(code, 'participants'), snapshot => {
    const riders = snapshot.val() || {};
    onRiders(riders, currentRoles);
    syncPeers(riders);
  }, reportError);
  stopRoles = onValue(roomRef(code, 'roles'), snapshot => {
    currentRoles = snapshot.val() || {};
    get(roomRef(code, 'participants')).then(snapshot => onRiders(snapshot.val() || {}, currentRoles)).catch(reportError);
  }, reportError);
  stopVotes?.();
  stopVotes = onValue(roomRef(code, 'votes'), snapshot => onVotes(snapshot.val() || {}), reportError);
}

async function publishRoom(state) {
  if (!roomCode) return;
  await runTransaction(roomRef(roomCode, 'data'), current => {
    if (!current) return state;
    const merged = { ...current, ...state };
    for (const key of ['route', 'stops', 'ideas']) {
      const items = new Map((current[key] || []).map(item => [item.id, item]));
      for (const item of state[key] || []) {
        const old = items.get(item.id);
        items.set(item.id, old ? { ...old, ...item, votes: Math.max(old.votes || 0, item.votes || 0) } : item);
      }
      merged[key] = [...items.values()];
    }
    return merged;
  });
}

async function updateLocation(coordinates) {
  if (!roomCode || !uid) return;
  await update(roomRef(roomCode, `participants/${uid}`), {
    coordinates,
    locationUpdatedAt: serverTimestamp()
  });
}

async function updateProfile(profile) {
  if (!roomCode || !uid) return;
  await update(roomRef(roomCode, `participants/${uid}`), {
    name: profile.name || 'Rider',
    initial: (profile.name || 'R').trim().charAt(0).toUpperCase(),
    color: profile.color || '#6f9075'
  });
}

async function setCoLeader(targetUid, enabled) {
  if (!roomCode || !uid || !targetUid || targetUid === uid) throw new Error('Choose another rider in this room.');
  const changes = {};
  changes[`roles/${targetUid}`] = enabled ? 'Co-leader' : null;
  await update(roomRef(roomCode), changes);
}

async function voteIdea(ideaId) {
  if (!roomCode || !uid) return;
  const result = await runTransaction(roomRef(roomCode, `votes/${ideaId}`), count => (count || 0) + 1);
  return result.snapshot.val();
}

function syncPeers(riders) {
  const joined = new Set(Object.keys(riders).filter(id => id !== uid));
  for (const [id, peer] of peers) {
    if (!joined.has(id)) {
      peer.stopSignal?.();
      peer.stopCandidates?.();
      peer.pc.close();
      peer.audio?.remove();
      peers.delete(id);
      remove(ref(db, pairPath(id))).catch(() => {});
    }
  }
  for (const id of joined) if (!peers.has(id)) connectPeer(id);
}

function connectPeer(peerId) {
  const initiator = uid < peerId;
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, ...(window.ROVE_CONFIG?.turnServers || [])]
  });
  const sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
  const audio = document.createElement('audio');
  audio.autoplay = true;
  audio.playsInline = true;
  audio.className = 'remote-audio';
  document.body.append(audio);
  const peer = { pc, sender, audio, queuedCandidates: [], remoteReady: false };
  peers.set(peerId, peer);

  const call = pairPath(peerId);
  const ownCandidates = ref(db, `${call}/${initiator ? 'callerCandidates' : 'calleeCandidates'}`);
  const remoteCandidates = ref(db, `${call}/${initiator ? 'calleeCandidates' : 'callerCandidates'}`);
  pc.onicecandidate = event => {
    if (event.candidate) push(ownCandidates, event.candidate.toJSON()).catch(reportError);
  };
  pc.ontrack = event => {
    peer.audio.srcObject = event.streams[0] || new MediaStream([event.track]);
    peer.audio.play().catch(() => {});
  };
  const stopRemoteCandidates = onChildAdded(remoteCandidates, snapshot => {
    const candidate = snapshot.val();
    if (!candidate) return;
    if (peer.remoteReady) pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
    else peer.queuedCandidates.push(candidate);
  });
  const applyQueued = async () => {
    peer.remoteReady = true;
    for (const candidate of peer.queuedCandidates.splice(0)) {
      try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
    }
  };

  if (initiator) {
    peer.stopSignal = onValue(ref(db, `${call}/answer`), async snapshot => {
      const answer = snapshot.val();
      if (!answer || pc.signalingState !== 'have-local-offer') return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(answer));
        await applyQueued();
      } catch (error) { console.warn('Could not apply voice answer', error); }
    });
    pc.createOffer().then(offer => pc.setLocalDescription(offer).then(() => set(ref(db, `${call}/offer`), pc.localDescription.toJSON()))).catch(reportError);
  } else {
    peer.stopSignal = onValue(ref(db, `${call}/offer`), async snapshot => {
      const offer = snapshot.val();
      if (!offer || pc.signalingState !== 'stable') return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        await applyQueued();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await set(ref(db, `${call}/answer`), pc.localDescription.toJSON());
      } catch (error) { console.warn('Could not answer voice call', error); }
    });
  }
  peer.stopCandidates = stopRemoteCandidates;
}

async function startTalking() {
  if (!roomCode) throw new Error('Join a shared room before using the walkie-talkie.');
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access needs HTTPS or localhost.');
  if (!micStream) micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const track = micStream.getAudioTracks()[0];
  track.enabled = true;
  await Promise.all([...peers.values()].map(peer => peer.sender.replaceTrack(track)));
}

function stopTalking() {
  micStream?.getAudioTracks().forEach(track => { track.enabled = false; });
}

async function leaveRoom() {
  stopTalking();
  micStream?.getTracks().forEach(track => track.stop());
  micStream = undefined;
  stopRoomData?.();
  stopParticipants?.();
  stopRoles?.();
  stopVotes?.();
  for (const [id, peer] of peers) {
    peer.stopSignal?.(); peer.stopCandidates?.(); peer.pc.close(); peer.audio?.remove();
    remove(ref(db, pairPath(id))).catch(() => {});
  }
  peers.clear();
  if (roomCode && uid) await remove(roomRef(roomCode, `participants/${uid}`));
  roomCode = undefined;
}

