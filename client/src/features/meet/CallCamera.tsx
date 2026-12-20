// client/src/features/meet/CallCamera.tsx
// Your camera in the 1:1 meeting room (20 Dec 2026, Shradha: change or blur the background in a meeting, as in events).
// The camera is the same engine the events use (lib/bgEngine): the chosen background is part of the picture itself and
// is remembered from the last event or meeting. The meeting never lets LiveKit open a camera of its own, or that one
// would go out with no background on it. Everything here sits inside the meeting's <LiveKitRoom>.

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CameraDisabledIcon, CameraIcon, MediaDeviceMenu, useConnectionState, useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { ConnectionState, RoomEvent, type Room } from 'livekit-client';
import { ImageIcon, Loader2 } from 'lucide-react';
import { useBgEngine } from '@/hooks/useBgEngine';
import { destroyBgEngine, getBgEngine } from '@/lib/bgEngine';
import { useToastStore } from '@/stores/toastStore';
import { BackgroundPanel } from '@/features/live/BackgroundPanel';
import { publishEngineCamera, turnCameraOn, useHealCameraOnReturn } from '@/features/live/BgCameraPublisher';

/** The longest the picture is held back for a remembered background: past it, being seen at all matters more. */
const BACKGROUND_WAIT_MS = 5_000;

const CAMERA_FAILED = "Your camera didn't turn on. Check that this site may use it in your browser settings.";

/**
 * Puts the camera in the room once it has connected (a video call; an audio call waits for the camera button), and lets
 * it go with the room. Unlike the events' publisher it leaves the camera in place while the room reconnects, so a short
 * network drop does not blank the picture, and a camera turned off stays off through one.
 */
export function CallCamera({ autoStart }: { autoStart: boolean }) {
  const room = useRoomContext();
  const connectionState = useConnectionState(room);
  const wasIn = useRef(false);

  useEffect(() => {
    getBgEngine().preferFullCapture();
    const letGo = () => {
      const track = getBgEngine().getTrack();
      if (track) void room.localParticipant.unpublishTrack(track, true).catch(() => undefined); // the room may have gone first
      void destroyBgEngine();
    };
    room.on(RoomEvent.Disconnected, letGo);
    return () => {
      room.off(RoomEvent.Disconnected, letGo);
      letGo();
    };
  }, [room]);

  useEffect(() => {
    if (connectionState !== ConnectionState.Connected) return;
    if (!autoStart && !getBgEngine().getTrack()) return;
    let cancelled = false;
    void (async () => {
      if (!wasIn.current) await openCamera();
      if (cancelled) return;
      if (await publishEngineCamera(room, () => cancelled, wasIn.current ? { keepMute: true } : { forceOn: true })) wasIn.current = true;
    })();
    return () => { cancelled = true; };
  }, [room, connectionState, autoStart]);

  useHealCameraOnReturn(room, connectionState);
  return null;
}

/** Open the camera with the remembered background already on it. */
async function openCamera(): Promise<void> {
  const engine = getBgEngine();
  await engine.ensureTrack();
  await engine.savedBackgroundReady(BACKGROUND_WAIT_MS);
}

/** Turn the camera on; in an audio call this is the first time it opens, so a camera picked in the menu is used now. */
async function cameraOn(room: Room): Promise<void> {
  if (!getBgEngine().getTrack()) await openCamera();
  await turnCameraOn(room);
  const picked = room.getActiveDevice('videoinput');
  const track = getBgEngine().getTrack();
  if (track && picked && picked !== 'default' && (await track.getDeviceId(false)) !== picked) await track.setDeviceId(picked);
}

/** The camera button and its device menu, drawn as LiveKit draws the microphone's beside it. */
export function CallCameraButton() {
  const room = useRoomContext();
  const connected = useConnectionState(room) === ConnectionState.Connected;
  const { localParticipant, isCameraEnabled } = useLocalParticipant();
  const { cameraCaptured } = useBgEngine();
  const addToast = useToastStore((s) => s.addToast);
  const [busy, setBusy] = useState(false);
  // Captured (its light is on) but not in the room yet: neither on nor off.
  const starting = busy || (cameraCaptured && !isCameraEnabled);

  const toggle = useCallback(async () => {
    setBusy(true);
    try {
      if (isCameraEnabled) await localParticipant.setCameraEnabled(false);
      else await cameraOn(room);
    } catch {
      addToast(isCameraEnabled ? "Your camera didn't turn off. Try again." : CAMERA_FAILED, 'error');
    } finally {
      setBusy(false);
    }
  }, [room, localParticipant, isCameraEnabled, addToast]);

  const label = isCameraEnabled ? 'Turn camera off' : 'Turn camera on';
  return (
    <div className="lk-button-group">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={starting || !connected}
        aria-busy={starting}
        aria-pressed={isCameraEnabled}
        aria-label={label}
        title={label}
        data-lk-source="camera"
        data-lk-enabled={isCameraEnabled}
        data-testid="call-camera"
        className="lk-button"
      >
        {starting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : isCameraEnabled ? <CameraIcon /> : <CameraDisabledIcon />}
      </button>
      <div className="lk-button-group-menu">
        <MediaDeviceMenu kind="videoinput" aria-label="Choose a camera" />
      </div>
    </div>
  );
}

/** Change or blur the background: there while the camera is on, on a device that can do it. */
export function BackgroundButton({ className }: { className: string }) {
  const bg = useBgEngine();
  const { isCameraEnabled } = useLocalParticipant();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (!bg.supported || !isCameraEnabled) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => { bg.prewarm(); setOpen(true); }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={bg.applying}
        aria-label="Change your background"
        title="Change your background"
        data-testid="call-background"
        className={className}
      >
        {bg.applying ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <ImageIcon className="h-5 w-5" aria-hidden="true" />}
        <span className="hidden md:inline">Background</span>
      </button>
      {open && createPortal(
        <BackgroundPanel current={bg.current} degraded={bg.degraded} applying={bg.applying} onApply={bg.apply} onUpload={bg.applyUpload} onClose={close} />,
        document.body,
      )}
    </>
  );
}
