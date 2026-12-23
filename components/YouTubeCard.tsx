import React, { useEffect, useRef, useState } from 'react';
import { youTubePreviewSrc } from './VideoThumbnail';

// Poster sources, sharpest first. hq720 (1280×720) exists for most uploads;
// a missing one comes back as a 120×90 grey placeholder, which counts as a miss.
// hqdefault (480×360) always exists. Both carry bars for non-16:9 videos — the
// cover crop below removes them, because the box already has the video's shape.
const posterChain = (id: string) => [
  `https://i.ytimg.com/vi/${id}/hq720.jpg`,
  `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
];

interface Props {
  id: string;
  aspect: number;          // the video's own shape (w/h)
  title?: string;
  playing: boolean;        // mount the muted preview player
  roundedClass?: string;
  eager?: boolean;
  onPosterLoad?: () => void;
}

/**
 * A YouTube card face: a bar-free poster and, while `playing`, a muted
 * chromeless player cover-cropped into the same box. The player is revealed
 * with a left-to-right wipe once YouTube reports it is actually playing, so
 * the card never flashes YouTube's black loading frame.
 */
const YouTubeCard: React.FC<Props> = ({ id, aspect, title, playing, roundedClass = 'rounded-xl', eager, onPosterLoad }) => {
  const sources = posterChain(id);
  const [srcIdx, setSrcIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => { setSrcIdx(0); }, [id]);
  useEffect(() => { if (!playing) setRevealed(false); }, [playing]);

  // Reveal on YouTube's own "playing" state (IFrame API over postMessage),
  // with a time fallback for browsers that block the message channel.
  useEffect(() => {
    if (!playing) return;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      try {
        const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        const state = d?.info?.playerState ?? (d?.event === 'onStateChange' ? d.info : undefined);
        if (state === 1) setRevealed(true);
      } catch { /* not ours */ }
    };
    window.addEventListener('message', onMessage);
    const fallback = setTimeout(() => setRevealed(true), 3500);
    return () => { window.removeEventListener('message', onMessage); clearTimeout(fallback); };
  }, [playing, id]);

  const coverStyle: React.CSSProperties = {
    position: 'absolute',
    left: '50%',
    top: '50%',
    // Cover the box at the video's shape whatever the box's own shape is
    // (masonry tiles can be resized freely).
    width: `max(100%, calc(100cqh * ${aspect}))`,
    height: `max(100%, calc(100cqw / ${aspect}))`,
    transform: 'translate(-50%, -50%)',
    border: 0,
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const playerSrc = `${youTubePreviewSrc(id)}&enablejsapi=1&origin=${encodeURIComponent(origin)}`;

  return (
    <div
      className={`absolute inset-0 overflow-hidden bg-neutral-900 ${roundedClass}`}
      style={{ containerType: 'size' } as React.CSSProperties}
    >
      {srcIdx < sources.length && (
        <img
          src={sources[srcIdx]}
          alt={title || 'video'}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          className="w-full h-full object-cover"
          style={coverStyle}
          onLoad={(e) => {
            const el = e.currentTarget;
            if (el.naturalWidth <= 120 && srcIdx + 1 < sources.length) { setSrcIdx(srcIdx + 1); return; }
            onPosterLoad?.();
          }}
          onError={() => {
            if (srcIdx + 1 < sources.length) setSrcIdx(srcIdx + 1);
            else { setSrcIdx(sources.length); onPosterLoad?.(); }
          }}
        />
      )}
      {playing && (
        <iframe
          ref={frameRef}
          src={playerSrc}
          title={title || 'YouTube preview'}
          allow="autoplay; encrypted-media; picture-in-picture"
          // pointer-events:none so a click/tap still opens the lightbox.
          className="pointer-events-none"
          style={{
            ...coverStyle,
            clipPath: revealed ? 'inset(0 0 0 0)' : 'inset(0 100% 0 0)',
            transition: 'clip-path 420ms cubic-bezier(.2,.7,.2,1)',
          }}
          onLoad={() => {
            // Subscribe to player events so we hear "playing".
            frameRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id }), '*');
          }}
        />
      )}
    </div>
  );
};

export default YouTubeCard;
