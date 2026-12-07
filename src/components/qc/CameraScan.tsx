'use client'

import { useEffect, useRef, useState } from 'react'
import { CameraScanGate, type CameraScanState } from '@/lib/qc/camera-scan-gate'
import { AIM, FinderGate, type FinderState } from '@/lib/dispatch/finder-scan'
import { finderDecoder, nativeDetector, runFinder } from '@/components/dispatch/finderDecoder'
import type { DecodeHintType as HintType } from '@zxing/library'

const PREFERENCE = 'loupe.qc.camera'
const DEVICE = 'loupe.qc.camera.device'
/** Off unless this browser last chose the camera; the 2D scanner gun is the usual tool (D128). */
function preferredOpen(): boolean {
  try { return localStorage.getItem(PREFERENCE) === 'on' } catch { return false }
}
function remember(open: boolean): void {
  try { localStorage.setItem(PREFERENCE, open ? 'on' : 'off') } catch { /* private mode */ }
}
/** Multi-lens phones list several back cameras; `facingMode` alone may pick a fixed-focus one, so the chosen lens is remembered. */
function rememberDevice(id: string): void {
  try { localStorage.setItem(DEVICE, id) } catch { /* private mode */ }
}

/** `look="finder"` (the fulfilment scan, D191): a dark viewfinder with the camera's words on it, a start cover each visit
 * (the tap Safari needs for sound and some phones for the camera prompt) and no remembered preference; `tools` sit in its
 * corner. The default look is Order QC's, unchanged. */
export interface CameraScanProps { onCode: (code: string) => void; paused: boolean; onOpenChange: (open: boolean) => void; onErrorChange?: (error: string) => void; look?: 'qc' | 'finder'; tools?: React.ReactNode; onStart?: () => void
  /** Finder only: a scan is being checked, so a ready camera says to keep scanning. */
  checking?: boolean }
export function CameraScan({ onCode, paused, onOpenChange, onErrorChange, look = 'qc', tools, onStart, checking = false }: CameraScanProps) {
  const finder = look === 'finder'
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [state, setState] = useState<CameraScanState | 'starting'>('starting')
  const [seen, setSeen] = useState<FinderState | 'starting'>('starting')
  const [deviceId, setDeviceId] = useState('')
  const [currentId, setCurrentId] = useState('')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [info, setInfo] = useState('')
  useEffect(() => { onErrorChange?.(error) }, [error, onErrorChange])
  const video = useRef<HTMLVideoElement>(null)
  const callback = useRef(onCode)
  const pausedRef = useRef(paused)
  const gate = useRef(new CameraScanGate())
  const finderGate = useRef(new FinderGate())
  useEffect(() => { callback.current = onCode }, [onCode])
  // Browser-only preference after hydration; server rendering always starts closed.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (!finder && preferredOpen()) setOpen(true); try { setDeviceId(localStorage.getItem(DEVICE) ?? '') } catch { /* private mode */ } }, [finder])
  useEffect(() => {
    pausedRef.current = paused
    if (paused) { gate.current.pause(); finderGate.current.pause() }
  }, [paused])
  useEffect(() => {
    onOpenChange(open)
    return () => onOpenChange(false)
  }, [open, onOpenChange])
  useEffect(() => {
    if (!open) return
    let cancelled = false
    let controls: { stop: () => void } | undefined
    let cameraTrack: MediaStreamTrack | undefined
    const element = video.current
    gate.current = new CameraScanGate()
    finderGate.current = new FinderGate()
    const resetGate = () => (finder ? finderGate : gate).current.pause()
    const cameraFailed = () => {
      if (cancelled) return
      setError(finder ? 'The camera stopped. Start it again, or type the number.' : 'Camera stopped. Check camera access, then start it again. Your QC counts are saved.')
      setOpen(false)
    }
    document.addEventListener('visibilitychange', resetGate)
    window.addEventListener('blur', resetGate)
    element?.addEventListener('error', cameraFailed)
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia || !element) throw new Error('Camera scanning needs HTTPS and camera access. You can also use a USB scanner or enter the code.')
        if (finder) {
          // The fulfilment finder (D191): the browser's detector or zxing on the aiming frame, a decode per video frame.
          const decode = finderDecoder(await nativeDetector())
          const lens: MediaTrackConstraints = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }
          const stream = await navigator.mediaDevices.getUserMedia({ video: { ...lens, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
          if (cancelled) { stream.getTracks().forEach(track => track.stop()); return }
          element.srcObject = stream
          await element.play()
          if (cancelled) return
          controls = runFinder(element, decode, sightings => {
            if (cancelled) return
            const track = stream.getVideoTracks()[0]
            if (track?.readyState === 'ended') { cameraFailed(); return }
            const outcome = finderGate.current.observe(sightings, performance.now(), pausedRef.current || document.visibilityState !== 'visible' || !track || track.muted || element.paused || element.readyState < 2)
            setSeen(outcome.state)
            if (outcome.code) callback.current(outcome.code)
          }, cameraFailed)
        } else {
          const [{ BrowserMultiFormatReader }, { NotFoundException, ChecksumException, FormatException, BarcodeFormat, DecodeHintType }] = await Promise.all([import('@zxing/browser'), import('@zxing/library')])
          if (cancelled) return
          // Loupe prints QR (default) or Code 128 labels; trying every symbology on each frame only slows small-label decodes.
          const reader = new BrowserMultiFormatReader(new Map<HintType, unknown>([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128]], [DecodeHintType.TRY_HARDER, true]]), { delayBetweenScanAttempts: 100, delayBetweenScanSuccess: 100 })
          // A 0.5 mm QR module is 1–2 px in the browser's default 640×480 stream; ask for 1080p so it is 4–5 px at 15 cm.
          const lens: MediaTrackConstraints = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }
          controls = await reader.decodeFromConstraints({ video: { ...lens, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }, element, (result, decodeError, scanner) => {
            if (cancelled) { scanner.stop(); return }
            if (decodeError && !(decodeError instanceof NotFoundException || decodeError instanceof ChecksumException || decodeError instanceof FormatException)) {
              scanner.stop(); cameraFailed(); return
            }
            const track = (element.srcObject as MediaStream | null)?.getVideoTracks()[0]
            if (track?.readyState === 'ended') { scanner.stop(); cameraFailed(); return }
            const frame = result ? { kind: 'code' as const, value: result.getText() } : { kind: decodeError instanceof NotFoundException ? 'empty' as const : 'unreadable' as const }
            const outcome = gate.current.observe(frame, performance.now(), pausedRef.current || document.visibilityState !== 'visible' || !track || track.muted || element.paused || element.readyState < 2)
            setState(outcome.state)
            if (outcome.code) callback.current(outcome.code)
          })
        }
        if (cancelled) { controls.stop(); return }
        cameraTrack = (element.srcObject as MediaStream | null)?.getVideoTracks()[0]
        cameraTrack?.addEventListener('ended', cameraFailed)
        cameraTrack?.addEventListener('mute', resetGate)
        // Continuous focus (Android; iOS focuses by itself) and 2× zoom so a 10 mm label fills the frame from 15 cm, beyond the lens's
        // minimum focus distance. Each advanced set is skipped, not fatal, where the phone cannot satisfy it.
        const zoom = (cameraTrack?.getCapabilities?.() as { zoom?: { min: number; max: number } } | undefined)?.zoom
        const advanced: Record<string, unknown>[] = [{ focusMode: 'continuous' }]
        if (zoom && zoom.max > 1) advanced.push({ zoom: Math.min(2, zoom.max) })
        await cameraTrack?.applyConstraints({ advanced: advanced as MediaTrackConstraintSet[] }).catch(() => undefined)
        // What the phone actually gave: shown on the preview so a blurred or low-detail stream can be diagnosed from the floor.
        const settings = (cameraTrack?.getSettings() ?? {}) as MediaTrackSettings & { focusMode?: string; zoom?: number }
        if (!cancelled) {
          setCurrentId(settings.deviceId ?? '')
          setInfo(`${settings.width ?? '?'}×${settings.height ?? '?'}${settings.zoom ? ` · ${settings.zoom}×` : ''}${settings.focusMode ? ` · ${settings.focusMode}` : ''} · ${cameraTrack?.label || 'camera'}`)
          navigator.mediaDevices.enumerateDevices().then(list => { if (!cancelled) setDevices(list.filter(item => item.kind === 'videoinput')) }).catch(() => undefined)
        }
      } catch (cause) {
        if (cancelled) return
        // A remembered lens that no longer exists (new phone, browser reset): fall back to the default back camera once.
        if (deviceId) { rememberDevice(''); setDeviceId(''); return }
        setError(cause instanceof Error ? cause.message : 'Could not open the camera. Check browser camera permission.'); setOpen(false)
      }
    }
    void start()
    return () => {
      cancelled = true; controls?.stop()
      document.removeEventListener('visibilitychange', resetGate)
      window.removeEventListener('blur', resetGate)
      element?.removeEventListener('error', cameraFailed)
      cameraTrack?.removeEventListener('ended', cameraFailed)
      cameraTrack?.removeEventListener('mute', resetGate)
      const stream = element?.srcObject
      if (typeof MediaStream !== 'undefined' && stream instanceof MediaStream) stream.getTracks().forEach(track => track.stop())
    }
  }, [open, deviceId, finder])
  const status = paused ? 'Scanning paused — wait for QC or follow the message above.' : {
    starting: 'Opening camera…', ready: 'Ready for the next pouch', steady: 'Hold the label steady…',
    remove: 'Remove this pouch from view. Wait for Ready before the next one.', paused: 'Waiting for a clear camera view…',
  }[state]
  const toggle = () => { setError(''); setState('starting'); setSeen('starting'); if (!finder) remember(!open); if (!open) onStart?.(); setOpen(!open) }
  const nextLens = () => {
    const ids = devices.map(item => item.deviceId)
    const next = ids[(ids.indexOf(currentId) + 1) % ids.length]
    rememberDevice(next); setDeviceId(next); setState('starting'); setSeen('starting'); setInfo('')
  }
  if (finder) return <Finder open={open} paused={paused} checking={checking} state={seen} error={error} info={info} video={video} tools={tools} toggle={toggle}
    lens={devices.length > 1 ? { at: Math.max(0, devices.findIndex(item => item.deviceId === currentId)) + 1, of: devices.length, next: nextLens } : null} />
  return <div className="mt-2">
    {!open && <button type="button" disabled={paused} onClick={toggle} className="min-h-11 min-w-11 rounded-pill bg-chip px-3 py-1.5 text-[15px] focus-visible:outline-2 disabled:opacity-40 md:px-4 md:py-2">Use phone camera instead</button>}
    {open && <div className="space-y-2">
      <p role="status" aria-live="polite" className="text-[15px] font-medium">{status}</p>
      <div className="flex flex-wrap gap-1.5">
        {devices.length > 1 && <button type="button" onClick={nextLens} className="min-h-11 min-w-11 rounded-pill bg-white/90 px-2.5 py-1 text-[15px] focus-visible:outline-2">Lens {Math.max(0, devices.findIndex(item => item.deviceId === currentId)) + 1}/{devices.length}</button>}
        <button type="button" onClick={toggle} aria-label="Stop camera" className="min-h-11 min-w-11 rounded-pill bg-white/90 px-2.5 py-1 text-[15px] focus-visible:outline-2">Stop</button>
      </div>
      {info && <p className="break-all font-mono text-[15px]">{info}</p>}
      <video ref={video} muted playsInline className="h-36 w-full rounded-panel bg-ink object-cover md:h-44" aria-label="Barcode camera preview" />
    </div>}
    {error && !onErrorChange && <p role="alert" className="mt-2 rounded-panel bg-amber p-3 text-[16px] text-black">{error}</p>}
  </div>
}

const FINDER_WORDS: Record<FinderState | 'starting', string> = {
  starting: 'Opening the camera…', ready: 'Ready. Point at the tracking barcode.', steady: 'Hold the barcode steady…',
  read: 'Read. Next parcel.', paused: 'Waiting for a clear camera view…',
}
/** The four corners of the aiming frame, drawn as backgrounds so they cost nothing per frame. */
const CORNERS: React.CSSProperties = {
  backgroundImage: Array.from({ length: 8 }, () => 'linear-gradient(rgba(255,255,255,.92),rgba(255,255,255,.92))').join(','),
  backgroundSize: '28px 3px,3px 28px,28px 3px,3px 28px,28px 3px,3px 28px,28px 3px,3px 28px',
  backgroundPosition: 'top left,top left,top right,top right,bottom left,bottom left,bottom right,bottom right',
  backgroundRepeat: 'no-repeat',
}
const tool = 'min-h-11 min-w-11 rounded-pill bg-white/15 px-3.5 text-[14px] font-semibold text-white backdrop-blur focus-visible:outline-2 focus-visible:outline-white'
const coverButton = 'min-h-12 rounded-pill bg-white px-5 text-[16px] font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white'

/** The viewfinder's line: the camera's own instruction, except that a camera with nothing new in view while a scan is
 * being checked says to keep scanning (the screen draft). */
export function finderWords(state: FinderState | 'starting', paused: boolean, checking: boolean): string {
  if (paused) return 'Scanning paused.'
  return checking && (state === 'ready' || state === 'read') ? 'Checking. Keep scanning.' : FINDER_WORDS[state]
}

export function Finder({ open, paused, checking = false, state, error, info, video, tools, toggle, lens }: { open: boolean; paused: boolean; checking?: boolean; state: FinderState | 'starting'; error: string; info: string
  video: React.RefObject<HTMLVideoElement | null>; tools?: React.ReactNode; toggle: () => void; lens: { at: number; of: number; next: () => void } | null }) {
  const blocked = /denied|permission|not allowed|notallowed/i.test(error)
  return <div aria-label="Camera" className="relative h-[clamp(150px,22dvh,210px)] shrink-0 overflow-hidden rounded-card bg-[radial-gradient(120%_90%_at_30%_20%,#2a5660_0%,#123a42_45%,#0a262c_100%)] text-white min-[860px]:h-[190px]">
    <video ref={video} muted playsInline title={info} className={`absolute inset-0 h-full w-full object-cover ${open ? '' : 'hidden'}`} aria-label="Barcode camera preview" />
    {open ? <>
      <div aria-hidden="true" className="absolute" style={{ ...CORNERS, left: `${AIM.left * 100}%`, right: `${AIM.right * 100}%`, top: `${AIM.top * 100}%`, bottom: `${AIM.bottom * 100}%` }} />
      <div className="absolute right-2.5 top-2.5 flex gap-1.5">
        {tools}
        {lens && <button type="button" onClick={lens.next} className={tool}>Lens {lens.at}/{lens.of}</button>}
        <button type="button" onClick={toggle} aria-label="Stop camera" className={tool}>Stop</button>
      </div>
      <div className="absolute inset-x-3 bottom-2.5 flex items-center gap-2">
        <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#7fe0d2]" />
        <p role="status" aria-live="polite" className="text-[16px] font-semibold [text-shadow:0_1px_2px_rgba(0,0,0,.4)]">{finderWords(state, paused, checking)}</p>
      </div>
    </> : <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[rgba(9,36,42,.72)] p-[18px] text-center" role={error ? 'alert' : undefined}>
      {error ? <>
        <h3 className="text-[19px] font-semibold">{blocked ? 'The camera is blocked' : 'The camera is off'}</h3>
        <p className="max-w-[32ch] text-[15px] text-[#d8ebe8]">{blocked ? 'Tap the lock next to the web address, choose Camera, then Allow. Or type the number.' : error}</p>
        <button type="button" onClick={toggle} className={coverButton}>Try the camera again</button>
      </> : <>
        <h3 className="text-[19px] font-semibold min-[860px]:hidden">Scan parcels</h3>
        <h3 className="hidden text-[19px] font-semibold min-[860px]:block">Camera off</h3>
        <p className="max-w-[32ch] text-[15px] text-[#d8ebe8] min-[860px]:hidden">The camera stays on. Scan one tracking barcode after another.</p>
        <p className="hidden max-w-[34ch] text-[15px] text-[#d8ebe8] min-[860px]:block">A USB scanner types into the box above. Press Enter after a number.</p>
        <button type="button" onClick={toggle} className={coverButton}><span className="min-[860px]:hidden">Start scanning</span><span className="hidden min-[860px]:inline">Use phone camera instead</span></button>
      </>}
    </div>}
  </div>
}
