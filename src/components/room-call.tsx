"use client";

import { useEffect, useRef, useState } from "react";
import { slotPrefix } from "@/lib/slot";
import { useSlot } from "./slot";

type Peer = { peer: string; userId: string; name: string | null; video?: boolean };
type Signal = { id: number; from: string; kind: "offer" | "answer" | "candidate"; data: unknown };
type Remote = { peer: string; name: string; stream: MediaStream | null; state: string };

const initials = (name: string) => name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
const newPeerId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The room's group call. Every browser in the call connects straight to every other (a mesh), which works well
 * for the handful of people a team sends. The server only passes the messages that set the connections up.
 */
/** Why a microphone or camera could not be opened, in words a person can act on. */
function deviceProblem(error: unknown, video: boolean): string {
  const name = (error as { name?: string })?.name ?? "";
  const what = video ? "camera and microphone" : "microphone";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return `The browser was not allowed to use your ${what}. Click the lock or settings icon beside the address bar, set ${video ? "Camera and Microphone" : "Microphone"} to Allow, then press the button again.`;
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return `No ${video ? "camera" : "microphone"} was found on this device.`;
  if (name === "NotReadableError" || name === "TrackStartError") return `Your ${what} is being used by another app (a meeting app, perhaps). Close it and try again.`;
  return `Your ${what} could not be opened (${name || "unknown reason"}).`;
}

export function RoomCall({ eventId, autoJoin }: { eventId: string; autoJoin?: "voice" | "video" }) {
  const slot = useSlot();
  const url = `${slotPrefix(slot)}/api/rooms/${eventId}/call`;
  const [phase, setPhase] = useState<"idle" | "joining" | "in">("idle");
  const [inCall, setInCall] = useState<Peer[]>([]);
  const [remotes, setRemotes] = useState<Remote[]>([]);
  const [muted, setMuted] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [hasVideo, setHasVideo] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const self = useRef<HTMLVideoElement>(null);
  const live = useRef<{
    me: string; stream: MediaStream; pcs: Map<string, RTCPeerConnection>; names: Map<string, string>;
    pending: Map<string, RTCIceCandidateInit[]>; ice: RTCIceServer[]; timer?: ReturnType<typeof setTimeout>; alive: boolean;
  } | null>(null);

  // While not in the call, show who is.
  useEffect(() => {
    if (phase !== "idle") return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (res.ok && alive) setInCall(((await res.json()) as { peers: Peer[] }).peers);
      } catch { /* try again shortly */ }
      if (alive) timer = setTimeout(look, 5000);
    };
    void look();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [phase, url]);

  // Leave cleanly when the tab closes.
  useEffect(() => {
    const bye = () => {
      const l = live.current;
      if (l) void fetch(url, { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "leave", peer: l.me }) });
    };
    window.addEventListener("pagehide", bye);
    return () => {
      window.removeEventListener("pagehide", bye);
      bye();
      teardown();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  const post = (body: Record<string, unknown>) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  function render() {
    const l = live.current;
    if (!l) return;
    setRemotes([...l.pcs.entries()].map(([peer, pc]) => ({
      peer, name: l.names.get(peer) ?? "Someone",
      stream: (pc as RTCPeerConnection & { _stream?: MediaStream })._stream ?? null,
      state: pc.connectionState,
    })));
  }

  function connection(peer: string): RTCPeerConnection {
    const l = live.current!;
    const existing = l.pcs.get(peer);
    if (existing) return existing;
    const pc = new RTCPeerConnection({ iceServers: l.ice }) as RTCPeerConnection & { _stream?: MediaStream };
    for (const track of l.stream.getTracks()) pc.addTrack(track, l.stream);
    // Someone on voice alone still asks to receive video, so a person who joins with a camera is seen whoever calls first.
    if (!l.stream.getVideoTracks().length) pc.addTransceiver("video", { direction: "recvonly" });
    pc.onicecandidate = (e) => {
      if (e.candidate) void post({ action: "signal", peer: l.me, to: peer, kind: "candidate", data: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      pc._stream = e.streams[0] ?? new MediaStream([e.track]);
      render();
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        pc.close();
        l.pcs.delete(peer);
      }
      render();
    };
    l.pcs.set(peer, pc);
    render();
    return pc;
  }

  async function call(peer: string) {
    const l = live.current!;
    const pc = connection(peer);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await post({ action: "signal", peer: l.me, to: peer, kind: "offer", data: pc.localDescription!.toJSON() });
  }

  async function handle(s: Signal) {
    const l = live.current!;
    if (s.kind === "offer") {
      let pc = l.pcs.get(s.from);
      if (pc && (pc.signalingState !== "stable" || pc.connectionState === "failed" || pc.connectionState === "closed")) {
        pc.close();
        l.pcs.delete(s.from);
        pc = undefined;
      }
      pc = connection(s.from);
      await pc.setRemoteDescription(s.data as RTCSessionDescriptionInit);
      for (const c of l.pending.get(s.from) ?? []) await pc.addIceCandidate(c).catch(() => {});
      l.pending.delete(s.from);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await post({ action: "signal", peer: l.me, to: s.from, kind: "answer", data: pc.localDescription!.toJSON() });
    } else if (s.kind === "answer") {
      const pc = l.pcs.get(s.from);
      if (pc && pc.signalingState === "have-local-offer") {
        await pc.setRemoteDescription(s.data as RTCSessionDescriptionInit);
        for (const c of l.pending.get(s.from) ?? []) await pc.addIceCandidate(c).catch(() => {});
        l.pending.delete(s.from);
      }
    } else {
      const pc = l.pcs.get(s.from);
      if (pc?.remoteDescription) await pc.addIceCandidate(s.data as RTCIceCandidateInit).catch(() => {});
      else l.pending.set(s.from, [...(l.pending.get(s.from) ?? []), s.data as RTCIceCandidateInit]);
    }
  }

  async function poll() {
    const l = live.current;
    if (!l || !l.alive) return;
    try {
      const res = await fetch(`${url}?peer=${l.me}`, { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { joined: boolean; peers: Peer[]; signals: Signal[]; iceServers: RTCIceServer[] };
        if (!data.joined) await post({ action: "join", peer: l.me, video: l.stream.getVideoTracks().length > 0 }); // dropped after a long pause: join again
        setProblem(null);
        for (const p of data.peers) l.names.set(p.peer, p.name ?? "Someone");
        for (const s of data.signals) await handle(s).catch((err) => console.warn("[call]", err));
        const present = new Set(data.peers.map((p) => p.peer));
        for (const [peer, pc] of l.pcs) if (!present.has(peer)) {
          pc.close();
          l.pcs.delete(peer);
        }
        // Of each pair, the one with the smaller id makes the first move, so two offers never cross.
        for (const p of data.peers) if (!l.pcs.has(p.peer) && l.me < p.peer) await call(p.peer).catch((err) => console.warn("[call]", err));
        render();
      } else setProblem("Reconnecting…");
    } catch {
      setProblem("Reconnecting…");
    }
    if (l.alive) l.timer = setTimeout(poll, 1000);
  }

  async function join(wantVideo: boolean) {
    setProblem(null);
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setProblem("Calls need the secure (https) address of this site, in an up-to-date browser.");
      return;
    }
    setPhase("joining");
    let stream: MediaStream;
    let video = wantVideo;
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    try {
      // The browser asks for permission here, the first time.
      stream = await navigator.mediaDevices.getUserMedia({ audio, video: video ? { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: "user" } : false });
    } catch (error) {
      // No camera, or the camera refused: carry on with voice rather than not at all.
      if (video && (error as { name?: string })?.name !== "NotAllowedError") {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
          video = false;
          setProblem("Your camera could not be opened, so you joined with voice only.");
        } catch (second) {
          setPhase("idle");
          setProblem(deviceProblem(second, false));
          return;
        }
      } else {
        setPhase("idle");
        setProblem(deviceProblem(error, video));
        return;
      }
    }
    const first = await fetch(url, { cache: "no-store" }).then((r) => r.json()).catch(() => null) as { iceServers?: RTCIceServer[] } | null;
    live.current = { me: newPeerId(), stream, pcs: new Map(), names: new Map(), pending: new Map(), ice: first?.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }], alive: true };
    const res = await post({ action: "join", peer: live.current.me, video });
    if (!res.ok) {
      teardown();
      setPhase("idle");
      setProblem("Could not join the call.");
      return;
    }
    setHasVideo(video);
    setCameraOn(video);
    setMuted(false);
    setPhase("in");
    void poll();
  }

  function teardown() {
    const l = live.current;
    if (!l) return;
    l.alive = false;
    clearTimeout(l.timer);
    for (const pc of l.pcs.values()) pc.close();
    for (const t of l.stream.getTracks()) t.stop();
    live.current = null;
    setRemotes([]);
  }

  async function leave() {
    const l = live.current;
    if (l) await post({ action: "leave", peer: l.me }).catch(() => {});
    teardown();
    setPhase("idle");
    setBig(false);
  }

  // Arriving from a "join the call" alert: join straight away (the browser still asks for permission the first time).
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoJoin || autoStarted.current) return;
    autoStarted.current = true;
    // Take the request off the address, so reloading the page does not join again.
    const url = new URL(window.location.href);
    url.searchParams.delete("join");
    window.history.replaceState(window.history.state, "", url);
    void join(autoJoin === "video");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoJoin]);

  useEffect(() => {
    if (phase === "in" && self.current && live.current) self.current.srcObject = live.current.stream;
  }, [phase, cameraOn]);

  function toggleMute() {
    const l = live.current;
    if (!l) return;
    for (const t of l.stream.getAudioTracks()) t.enabled = muted;
    setMuted(!muted);
  }
  function toggleCamera() {
    const l = live.current;
    if (!l) return;
    for (const t of l.stream.getVideoTracks()) t.enabled = !cameraOn;
    setCameraOn(!cameraOn);
  }

  if (phase !== "in") {
    return (
      <div className="call idle">
        <div className="call-who">
          {inCall.length ? (
            <>
              <span className="live-dot" />
              <span><b>{[...new Set(inCall.map((p) => p.name ?? "Someone"))].join(", ")}</b> {new Set(inCall.map((p) => p.userId)).size === 1 ? "is" : "are"} on a {inCall.some((p) => p.video) ? "video" : "voice"} call</span>
            </>
          ) : <span className="muted">No call right now. Start one and the team is alerted, wherever they are in the app.</span>}
        </div>
        <div className="call-actions">
          <button className="primary" type="button" disabled={phase === "joining"} onClick={() => join(false)}>{inCall.length ? "Join with voice" : "Start a voice call"}</button>
          <button type="button" disabled={phase === "joining"} onClick={() => join(true)}>{inCall.length ? "Join with video" : "Video call"}</button>
        </div>
        {problem && <p className="small chat-problem">{problem}</p>}
      </div>
    );
  }

  return (
    <div className={`call in ${big ? "big" : ""}`}>
      <div className="call-top">
        <span><span className="live-dot" />{remotes.length ? `On a call with ${remotes.map((r) => r.name.split(" ")[0]).join(", ")}` : "Waiting for the team"}</span>
        <button type="button" className="link" onClick={() => setBig(!big)}>{big ? "Make smaller" : "Full screen"}</button>
      </div>
      {needsTap && <button type="button" className="ghost" onClick={() => { document.querySelectorAll<HTMLVideoElement>(".call video").forEach((v) => void v.play().catch(() => {})); setNeedsTap(false); }}>Tap to hear the call</button>}
      <div className={`call-grid n${Math.min(remotes.length + 1, 6)}`}>
        <div className="tile me">
          {hasVideo && cameraOn ? <video ref={self} autoPlay playsInline muted /> : <span className="tile-face">You</span>}
          <span className="tile-name">You{muted ? " · muted" : ""}</span>
        </div>
        {remotes.map((r) => <RemoteTile key={r.peer} remote={r} onBlocked={() => setNeedsTap(true)} />)}
        {remotes.length === 0 && <div className="tile waiting"><span className="small muted">Waiting for the team to join…</span></div>}
      </div>
      <div className="call-actions">
        <button type="button" onClick={toggleMute} aria-pressed={muted}>{muted ? "Unmute" : "Mute"}</button>
        {hasVideo && <button type="button" onClick={toggleCamera} aria-pressed={!cameraOn}>{cameraOn ? "Camera off" : "Camera on"}</button>}
        <button type="button" className="danger" onClick={leave}>Leave call</button>
      </div>
      {problem && <p className="small chat-problem">{problem}</p>}
    </div>
  );
}

function RemoteTile({ remote, onBlocked }: { remote: Remote; onBlocked: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [showsVideo, setShowsVideo] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = remote.stream;
    // A browser that will not play sound until the page is touched says so here; the call then offers a button.
    if (remote.stream) void el.play().catch(() => onBlocked());
    const check = () => setShowsVideo(!!remote.stream?.getVideoTracks().some((t) => t.enabled && !t.muted));
    check();
    const tracks = remote.stream?.getVideoTracks() ?? [];
    for (const t of tracks) {
      t.addEventListener("mute", check);
      t.addEventListener("unmute", check);
    }
    remote.stream?.addEventListener("addtrack", check);
    return () => {
      for (const t of tracks) {
        t.removeEventListener("mute", check);
        t.removeEventListener("unmute", check);
      }
      remote.stream?.removeEventListener("addtrack", check);
    };
  }, [remote.stream]);
  const connecting = remote.state !== "connected";
  return (
    <div className="tile">
      <video ref={ref} autoPlay playsInline style={{ display: showsVideo ? "block" : "none" }} />
      {!showsVideo && <span className="tile-face">{initials(remote.name)}</span>}
      <span className="tile-name">{remote.name}{connecting ? " · connecting" : ""}</span>
    </div>
  );
}
