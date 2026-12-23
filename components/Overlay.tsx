import React, { useEffect, useLayoutEffect, useState, useMemo, useRef, useCallback } from 'react';
import { isCutout, MediaItem, TITLE_SIZE_PX } from '../constants';
import { getYouTubeId } from './VideoThumbnail';
import { declaredYouTubeAspect, measureYouTubeAspect } from './youtubePreview';

const GOOGLE_API_KEY = import.meta.env.VITE_GOOGLE_API_KEY;
const MIN_SCALE = 1;
const MAX_SCALE = 8;

interface OverlayProps {
  artwork: MediaItem | null;
  items?: MediaItem[];
  onNavigate?: (item: MediaItem) => void;
  onClose: () => void;
  titleDefaults?: { font?: string; size?: 'S' | 'M' | 'L' | 'XL'; color?: string };
  galleryId?: string | null;
  onCommentItem?: (item: MediaItem) => void;
}

const extractDriveId = (url: string): string | null => {
  if (!url) return null;
  const m1 = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m2) return m2[1];
  const m3 = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (m3) return m3[1];
  return null;
};

// Remember each Drive file's resolved kind so re-opening never re-probes the
// (rate-limited) Drive API. Only real probe results are cached — never timeouts.
const driveKindCache = new Map<string, 'image' | 'iframe'>();

const Overlay: React.FC<OverlayProps> = ({ artwork, items = [], onNavigate, onClose, titleDefaults = {}, galleryId, onCommentItem }) => {
  const [visible, setVisible] = useState(false);
  const [driveMode, setDriveMode] = useState<'loading' | 'image' | 'video' | 'iframe'>('loading');
  const [mediaReady, setMediaReady] = useState(false);

  // --- Zoom / pan state ---
  const [scale, setScale] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  // The lightbox player box takes the video's own shape (4:3 and Shorts were
  // shown pillarboxed inside a fixed 16:9 box).
  const [ytAspect, setYtAspect] = useState<number | null>(null);
  useEffect(() => {
    const id = artwork ? getYouTubeId(artwork) : null;
    if (!artwork || !id) { setYtAspect(null); return; }
    let alive = true;
    setYtAspect(declaredYouTubeAspect(artwork));
    measureYouTubeAspect(id).then((r) => { if (alive && r) setYtAspect(r); });
    return () => { alive = false; };
  }, [artwork]);
  const dragStart = useRef({ x: 0, y: 0 });
  const pinchDist = useRef<number | null>(null);
  const imgWrapRef = useRef<HTMLDivElement>(null);

  const resetZoom = useCallback(() => { setScale(1); setPanX(0); setPanY(0); }, []);

  // Reset when artwork changes
  useEffect(() => { resetZoom(); setMediaReady(false); }, [artwork, resetZoom]);

  // Prev / next navigation
  const currentIndex = artwork ? items.findIndex((i) => i.id === artwork.id) : -1;
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < items.length - 1;
  const goTo = useCallback((index: number) => {
    if (items[index] && onNavigate) onNavigate(items[index]);
  }, [items, onNavigate]);

  // Preload ONLY the neighbours' lightweight preview thumbnail so the next/prev
  // toggle shows instantly. We deliberately do NOT prefetch the full-res image:
  // that goes through the metered Google API key endpoint, and prefetching it
  // eagerly drained the same quota the gallery's animated video thumbnails rely
  // on — starving them until the GIF loops died and videos hung. The preview
  // uses Drive's free thumbnail service, so warming it is cheap and safe.
  useEffect(() => {
    if (currentIndex < 0) return;
    const warm = (item?: MediaItem) => {
      if (item && item.kind === 'image' && item.previewUrl) {
        const p = new Image();
        p.src = item.previewUrl;
      }
    };
    warm(items[currentIndex - 1]);
    warm(items[currentIndex + 1]);
  }, [currentIndex, items]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && hasPrev) goTo(currentIndex - 1);
      if (e.key === 'ArrowRight' && hasNext) goTo(currentIndex + 1);
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasPrev, hasNext, currentIndex, goTo, onClose]);

  // Drive type detection
  useEffect(() => {
    if (!artwork) { setVisible(false); return; }
    requestAnimationFrame(() => setVisible(true));
    setDriveMode('loading');

    const isDrive = artwork.fullUrl.includes('drive.google.com') || (artwork as any).provider === 'gdrive';
    // Marked stills are known images. A timed-out Drive probe would open the framed player.
    if (!isDrive || isCutout(artwork)) { setDriveMode('image'); return; }

    // NOTE: every Drive item is parsed as kind:'image' upstream (the real type
    // isn't known without asking Drive), so we resolve it here — from the cache
    // if we've probed this file before, otherwise via the mime probe below. The
    // loading flash it used to cause is now hidden by the preview thumbnail
    // shown during the 'loading' state.
    const id = extractDriveId(artwork.fullUrl) || extractDriveId((artwork as any).embedUrl);
    if (!id) { setDriveMode('iframe'); return; }

    // No API key, or we already know this file — resolve instantly, no probe.
    const known = driveKindCache.get(id);
    if (known) { setDriveMode(known); return; }
    if (!GOOGLE_API_KEY) { setDriveMode('image'); return; }

    // Probe the Drive mime type to tell images from videos — but the API key is
    // rate-limited and the request can stall for 15s+, hanging the open on a
    // spinner. So we CAP it: whichever comes first wins, and we never wait past
    // the timeout. Videos (and any non-image) resolve to Drive's embedded
    // /preview player, which starts fast and needs no API key — much snappier
    // than streaming the raw file through the metered endpoint.
    setDriveMode('loading');
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; setDriveMode('iframe'); } }, 2500);
    fetch(`https://www.googleapis.com/drive/v3/files/${id}?fields=mimeType&key=${GOOGLE_API_KEY}`)
      .then((r) => r.ok ? r.json() : Promise.reject(new Error(`Drive mime probe failed: ${r.status}`)))
      .then((d) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const mime = typeof d.mimeType === 'string' ? d.mimeType : '';
        const kind: 'image' | 'iframe' = mime.startsWith('image/') ? 'image' : 'iframe';
        driveKindCache.set(id, kind);
        setDriveMode(kind);
      })
      .catch(() => { if (!settled) { settled = true; clearTimeout(timer); setDriveMode('iframe'); } });
    return () => { settled = true; clearTimeout(timer); };
  }, [artwork]);

  // Non-passive wheel listener — useLayoutEffect fires synchronously after DOM
  // mutations, so imgWrapRef.current is guaranteed to be set when driveMode='image'.
  useLayoutEffect(() => {
    const el = imgWrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.9;
      setScale((prev) => {
        const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prev * factor));
        if (next <= MIN_SCALE) { setPanX(0); setPanY(0); }
        return next;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [artwork, driveMode]);

  // Global mouse tracking while dragging
  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => {
      setPanX(e.clientX - dragStart.current.x);
      setPanY(e.clientY - dragStart.current.y);
    };
    const onUp = () => setIsDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, [isDragging]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (scale <= MIN_SCALE) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
    dragStart.current = { x: e.clientX - panX, y: e.clientY - panY };
  };

  const getPinchDist = (touches: React.TouchList) =>
    Math.hypot(touches[1].clientX - touches[0].clientX, touches[1].clientY - touches[0].clientY);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      pinchDist.current = getPinchDist(e.touches);
    } else if (e.touches.length === 1 && scale > MIN_SCALE) {
      setIsDragging(true);
      dragStart.current = { x: e.touches[0].clientX - panX, y: e.touches[0].clientY - panY };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchDist.current !== null) {
      const newDist = getPinchDist(e.touches);
      const factor = newDist / pinchDist.current;
      setScale((prev) => {
        const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prev * factor));
        if (next <= MIN_SCALE) { setPanX(0); setPanY(0); }
        return next;
      });
      pinchDist.current = newDist;
    } else if (e.touches.length === 1 && isDragging) {
      setPanX(e.touches[0].clientX - dragStart.current.x);
      setPanY(e.touches[0].clientY - dragStart.current.y);
    }
  };

  const handleTouchEnd = () => { setIsDragging(false); pinchDist.current = null; };

  const config = useMemo(() => {
    if (!artwork) return null;
    const url = artwork.fullUrl;

    if (url.includes('youtube.com') || url.includes('youtu.be')) {
      const videoId = url.split('v=')[1] || url.split('/').pop();
      const cleanId = videoId?.split('&')[0].split('?')[0];
      // controls=0 (+ modest chrome) so YouTube's own center play/pause button
      // and scrubber don't linger over the piece the way the default player did
      // (Drive's player auto-hides; YouTube's didn't). Mirrors the hover-thumb
      // params. Click still toggles play/pause.
      return { type: 'iframe', src: `https://www.youtube.com/embed/${cleanId}?autoplay=1&rel=0&controls=0&modestbranding=1&playsinline=1&disablekb=1&fs=0&iv_load_policy=3`, ratio: 'fixed' };
    }

    if (url.includes('vimeo.com')) {
      const match = url.match(/vimeo\.com\/(?:.*\/)?(\d+)/);
      const videoId = match ? match[1] : null;
      if (videoId) return { type: 'iframe', src: `https://player.vimeo.com/video/${videoId}?autoplay=1&title=0&byline=0&portrait=0`, ratio: 'fixed' };
    }

    if (url.includes('tiktok.com')) {
      // fullUrl is already the embed URL (see constants.ts) — TikTok's tall
      // aspect ratio needs its own frame instead of the 16:9 'fixed' box.
      return { type: 'iframe', src: url, ratio: 'tiktok' };
    }

    const isDrive = url.includes('drive.google.com') || (artwork as any).provider === 'gdrive';
    if (isDrive) {
      const id = extractDriveId(url) || extractDriveId((artwork as any).embedUrl);
      if (id) {
        if (isCutout(artwork) && driveMode !== 'iframe') return { type: 'image', src: artwork.fullUrl };
        if (driveMode === 'loading') return { type: 'loading' };
        if (driveMode === 'video') {
            // Actual video bytes have no fast free equivalent — this has to go
            // through the metered API key (or the /preview iframe below, if
            // there's no key at all).
            const src = GOOGLE_API_KEY
              ? `https://www.googleapis.com/drive/v3/files/${id}?alt=media&key=${GOOGLE_API_KEY}`
              : `https://drive.google.com/uc?export=view&id=${id}`;
            return { type: 'video', src };
          }
        if (driveMode === 'image') {
            // Drive's free CDN-backed thumbnail endpoint, capped at 4000px —
            // the same one gallery cards already use. This used to stream the
            // ORIGINAL file through the metered API key instead, which is why
            // opening a big Drive photo could take far longer than everything
            // else in the gallery (and burned the same rate-limited quota the
            // video preview loops depend on). 4000px is plenty for the lightbox.
            return { type: 'image', src: `https://drive.google.com/thumbnail?id=${id}&sz=s4000` };
          }
        return { type: 'iframe', src: `https://drive.google.com/file/d/${id}/preview`, ratio: 'flexible' };
      }
    }

    if (artwork.kind === 'video' || url.match(/\.(mp4|webm|mov|ogg)$/i)) return { type: 'video', src: artwork.videoUrl || url };
    return { type: 'image', src: url };
  }, [artwork, driveMode]);

  useEffect(() => {
    setMediaReady(config?.type === 'loading');
  }, [config?.type, config?.src]);

  if (!artwork || !config) return null;

  const cutout = isCutout(artwork);
  const stillClass = cutout
    ? 'max-w-[90vw] sm:max-w-[calc(100vw-9rem)] max-h-[calc(100dvh-9rem)] w-auto h-auto object-contain block select-none'
    : 'max-w-[90vw] max-h-[85vh] w-auto h-auto object-contain rounded-lg shadow-2xl block select-none';
  const arrowPosition = cutout
    ? 'bottom-3 sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2'
    : 'top-1/2 -translate-y-1/2';
  const isZoomed = scale > MIN_SCALE;
  const mediaRevealStyle: React.CSSProperties = {
    opacity: mediaReady ? 1 : 0,
    transform: mediaReady ? 'scale(1)' : 'scale(0.65)',
    filter: mediaReady ? 'blur(0px)' : 'blur(18px)',
    transition: 'opacity 650ms cubic-bezier(0.16, 1, 0.3, 1), transform 650ms cubic-bezier(0.16, 1, 0.3, 1), filter 650ms cubic-bezier(0.16, 1, 0.3, 1)',
    willChange: 'opacity, transform, filter',
  };
  // Small, non-obscuring loader: sits at the bottom so the frame that's already
  // coming up (preview poster / first paint) stays fully visible behind it,
  // instead of a big centered spinner blotting out the image.
  const LoadingSpinner = () => (
    <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full bg-black/45 px-3 py-1.5 backdrop-blur-sm text-white/85 pointer-events-none">
      <div className="w-3.5 h-3.5 border-2 border-white/25 border-t-white rounded-full animate-spin" />
      <span className="text-[11px] font-medium tracking-wide">Loading…</span>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center">

      {/* Backdrop */}
      <div
        className={`absolute inset-0 ${cutout ? 'bg-slate-950/70 backdrop-blur-2xl' : 'bg-black/20 backdrop-blur-sm'} transition-opacity duration-300 ${visible ? 'opacity-100' : 'opacity-0'}`}
        onClick={onClose}
      />

      {/* Content layer */}
      <div className={`relative z-10 w-full h-full flex flex-col items-center justify-center pointer-events-none transition-transform duration-500 ${visible ? 'scale-100' : 'scale-90'}`}>

        {/* Close */}
        <button
          onClick={onClose}
          className="absolute top-4 right-4 pointer-events-auto p-3 rounded-full bg-white/10 text-white hover:bg-white/20 transition z-50 backdrop-blur-md shadow-lg"
        >
          <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        {/* Prev / Next chevrons */}
        {hasPrev && (
          <button
            onClick={() => goTo(currentIndex - 1)}
            className={`absolute left-3 ${arrowPosition} pointer-events-auto p-3 rounded-full bg-white/10 text-white hover:bg-white/25 active:scale-95 transition z-50 backdrop-blur-md shadow-lg`}
            aria-label="Previous"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
        )}
        {hasNext && (
          <button
            onClick={() => goTo(currentIndex + 1)}
            className={`absolute right-3 ${arrowPosition} pointer-events-auto p-3 rounded-full bg-white/10 text-white hover:bg-white/25 active:scale-95 transition z-50 backdrop-blur-md shadow-lg`}
            aria-label="Next"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}

        {/* Zoom hint */}
        {isZoomed && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 pointer-events-auto z-50">
            <button
              onClick={resetZoom}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-black/50 backdrop-blur-sm rounded-full text-white/80 text-[11px] font-medium border border-white/10"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /><path strokeLinecap="round" strokeLinejoin="round" d="M9 11h4M11 9v4" /></svg>
              {Math.round(scale * 100)}% · double-click to reset
            </button>
          </div>
        )}

        {/* Media container */}
        <div
          className="pointer-events-auto relative flex items-center justify-center"
          style={{ maxWidth: '95vw', maxHeight: '85vh' }}
          onClick={(e) => e.stopPropagation()}
        >
          {config.type !== 'loading' && !mediaReady &&
            !(config.type === 'image' && artwork.previewUrl) && <LoadingSpinner />}
          {config.type === 'loading' ? (
            artwork.previewUrl ? (
              // While the Drive mime probe runs, show the preview thumbnail (a
              // poster frame for videos) so the open never blanks to a spinner.
              <div className="relative flex items-center justify-center">
                <img
                  src={artwork.previewUrl}
                  alt=""
                  aria-hidden
                  className={stillClass}
                  style={{ filter: 'blur(2px)' }}
                  draggable={false}
                />
                <LoadingSpinner />
              </div>
            ) : (
              <div className="relative flex h-40 w-64 items-center justify-center text-white/80">
                <LoadingSpinner />
              </div>
            )
          ) : config.type === 'iframe' ? (
            <div
              className={`bg-black shadow-2xl rounded-lg overflow-hidden ${
                config.ratio === 'fixed' && ytAspect && ytAspect < 1.5
                  ? 'w-auto h-[80vh] max-w-[90vw]'
                  : config.ratio === 'fixed'
                  ? 'w-[90vw] max-w-7xl aspect-video max-h-[80vh]'
                  : config.ratio === 'tiktok'
                  ? 'w-auto h-[85vh] aspect-[9/16] max-w-[90vw]'
                  : 'w-[90vw] h-[80vh] max-w-7xl'
              }`}
              style={config.ratio === 'fixed' && ytAspect && ytAspect < 1.5 ? { ...mediaRevealStyle, aspectRatio: String(ytAspect) } : mediaRevealStyle}
            >
              <iframe src={config.src} title="Content" className="w-full h-full border-0" allow="autoplay; encrypted-media; fullscreen" allowFullScreen onLoad={() => setMediaReady(true)} />
            </div>
          ) : config.type === 'video' ? (
            <video
              src={config.src}
              controls
              autoPlay
              playsInline
              className="max-w-full max-h-[85vh] w-auto h-auto object-contain rounded-lg shadow-2xl"
              style={mediaRevealStyle}
              onLoadedData={() => setMediaReady(true)}
              onCanPlay={() => setMediaReady(true)}
              onError={() => { setMediaReady(false); if ((artwork as any).provider === 'gdrive') setDriveMode('iframe'); }}
            />
          ) : (
            /* Zoomable image — low-res preview shows instantly (usually already
               cached from the grid); the full-res image fades in over it once
               decoded, so toggling never blanks to a spinner. */
            <div
              ref={imgWrapRef}
              onMouseDown={handleMouseDown}
              onDoubleClick={resetZoom}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              style={{
                cursor: isZoomed ? (isDragging ? 'grabbing' : 'grab') : 'zoom-in',
                touchAction: 'none',
                userSelect: 'none',
              }}
            >
              <div
                className="relative"
                style={{
                  transform: `translate(${panX}px, ${panY}px) scale(${scale})`,
                  transformOrigin: 'center center',
                  transition: isDragging ? 'none' : 'transform 0.12s ease-out',
                }}
              >
                {/* The preview sizes the box. Hide it under cutouts to avoid doubling alpha. */}
                <img
                  src={artwork.previewUrl || config.src}
                  alt=""
                  aria-hidden
                  className={stillClass}
                  draggable={false}
                  style={{
                    visibility: cutout && mediaReady ? 'hidden' : undefined,
                    filter: mediaReady ? 'blur(0px)' : 'blur(6px)',
                    transition: 'filter 300ms ease-out',
                  }}
                />
                {/* Full-res: fades in over the preview once decoded */}
                <img
                  src={config.src}
                  alt={(cutout && artwork.alt) || artwork.title || 'Artwork'}
                  className={`absolute inset-0 w-full h-full object-contain block select-none ${cutout ? '' : 'rounded-lg'}`}
                  draggable={false}
                  style={{ opacity: mediaReady ? 1 : 0, transition: cutout ? 'none' : 'opacity 400ms ease-out' }}
                  onLoad={() => setMediaReady(true)}
                  onError={(event) => {
                    const image = event.currentTarget;
                    if (cutout && artwork.previewUrl && image.getAttribute('src') !== artwork.previewUrl) {
                      image.src = artwork.previewUrl;
                      return;
                    }
                    setMediaReady(false);
                    setDriveMode('iframe');
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Info bar */}
        {(artwork.title || artwork.description) && (
          <div className="mt-4 pointer-events-auto px-6 py-3 bg-black/60 backdrop-blur-md rounded-full text-white text-center max-w-xl animate-in slide-in-from-bottom-4 duration-700 border border-white/10 shadow-lg">
            {artwork.title && (
              <h2
                className="font-bold"
                style={{
                  fontFamily: `'${artwork.titleFont || titleDefaults.font || 'Inter'}', sans-serif`,
                  fontSize: `${TITLE_SIZE_PX[artwork.titleSize || titleDefaults.size || 'M']}px`,
                  color: artwork.titleColor || titleDefaults.color || undefined,
                }}
              >
                {artwork.title}
              </h2>
            )}
            {artwork.description && <p className="text-xs text-slate-300 mt-0.5">{artwork.description}</p>}
          </div>
        )}

        {/* Comment on this piece */}
        {galleryId && onCommentItem && (
          <button
            onClick={() => onCommentItem(artwork)}
            className="mt-3 pointer-events-auto flex items-center gap-1.5 px-4 py-2 bg-white/10 hover:bg-white/20 backdrop-blur-md rounded-full text-white text-xs font-semibold border border-white/20 transition animate-in slide-in-from-bottom-4 duration-700"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
            Comment on this piece
          </button>
        )}
      </div>
    </div>
  );
};

export default Overlay;
