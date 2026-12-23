import ResilientImage from './ResilientImage';
import React, { useMemo, useRef, useState, useEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import YouTubeCard from './YouTubeCard';
import { useYouTubeAspect, usePreviewSlot, reportPreviewScore, autoPreviewEnabled } from './youtubePreview';
import { OrbitControls, Float, Html } from '@react-three/drei';
import * as THREE from 'three';
import {
  isCutout,
  getSphereCoordinates,
  getCarouselCoordinates,
  getGalleryRadius,
  MediaItem,
  TITLE_SIZE_PX,
} from '../constants';
import { loopVideoFirstSecond, useAnimatedVideoPreviewSource, getYouTubeId } from './VideoThumbnail';

// How many cards auto-stream their video preview on load (the rest wait for
// hover). Each stream goes through the single rate-limited Google API key, so
// phones — bandwidth-metered AND hoverless, so this eager set is the ONLY motion
// a touch user ever sees — get a tighter budget: 6 parallel streams there tend to
// all stall and fall back to static, whereas 2 actually load and loop reliably.
// Evaluated once at module load; the eager count doesn't need to react to resize.
const EAGER_PREVIEW_COUNT =
  typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches ? 2 : 6;

export interface TitleStyle {
  font?: string;
  size?: 'S' | 'M' | 'L' | 'XL';
  color?: string;
}

interface ItemProps {
  item: MediaItem;
  position: [number, number, number];
  onClick: (item: MediaItem) => void;
  index: number;
  clearing: boolean;
  scale: number;
  floatEnabled: boolean;
  titleDefaults: TitleStyle;
}

const normalizeSize = (aspectRatio: number | undefined, scale: number) => {
  const base = 220 * scale;
  const min = 150 * scale;
  const max = 260 * scale;

  if (!aspectRatio || Number.isNaN(aspectRatio)) {
    return { width: base, height: base };
  }

  if (aspectRatio >= 1) {
    const width = base;
    const height = Math.min(max, Math.max(min, base / aspectRatio));
    return { width, height };
  }

  const height = base;
  const width = Math.min(max, Math.max(min, base * aspectRatio));
  return { width, height };
};

const GalleryItem = ({
  item,
  position,
  onClick,
  index,
  clearing,
  scale,
  floatEnabled,
  titleDefaults,
}: ItemProps) => {
  const groupRef = useRef<THREE.Group>(null);
  const [hovered, setHover] = useState(false);
  const [loaded, setLoaded] = useState(item.kind === 'text');
  const [mounted, setMounted] = useState(false);
  const cutout = isCutout(item);
  const [videoFailed, setVideoFailed] = useState(false);
  // Auto-animate only the first few cards; the rest animate on hover. Each Drive
  // video preview streams through the single rate-limited Google API key, so a
  // big initial burst (was 12) tipped the key over and ALL loops fell back to
  // static. Fewer concurrent streams = the loops that do run actually load.
  const previewActive = !cutout && (hovered || index < EAGER_PREVIEW_COUNT);
  const videoPreviewSource = useAnimatedVideoPreviewSource(item, previewActive);
  // YouTube: the card takes the video's own shape (no baked-in bars), and a
  // muted preview plays on hover OR when this card holds one of the few
  // "nearest the viewer" slots — the only way touch screens ever see motion.
  const youTubeId = getYouTubeId(item);
  const ytAspect = useYouTubeAspect(item);
  const ytSlot = usePreviewSlot(item.id, !!youTubeId && !clearing);
  const ytPlaying = !!youTubeId && (hovered || ytSlot);
  const projected = useRef(new THREE.Vector3());
  const frameTick = useRef(index % 12);

  // Direct videos and detected Google Drive videos render as a short muted
  // loop in card space, like a lightweight GIF preview. Full playback still
  // belongs to the lightbox. If the video probe/player fails, fall back to the
  // saved still thumbnail.
  const showVideoFrame = !!videoPreviewSource && !videoFailed;

  useEffect(() => {
    setVideoFailed(false);
  }, [item.id, videoPreviewSource]);

  // C: canvas.w encodes the per-item size set in the Edit tab (S/M/L/XL or masonry resize)
  const emphasis = Math.max(0.55, Math.min(2.2, (item.canvas?.w ?? 240) / 240));
  const effectiveScale = scale * emphasis;

  const [computedSize, setComputedSize] = useState<{ width: number; height: number }>(() =>
    normalizeSize(item.aspectRatio, effectiveScale),
  );

  // Ensure no part of the card is ever frustum-culled by the 3D engine.
  useEffect(() => {
    if (!groupRef.current) return;
    groupRef.current.traverse((obj) => {
      obj.frustumCulled = false;
    });
    groupRef.current.frustumCulled = false;
  }, []);

  // Staggered entrance, capped so the last card never waits more than 1.5s.
  useEffect(() => {
    const timeout = setTimeout(() => {
      setMounted(true);
    }, Math.min(index * 20, 1500));
    return () => clearTimeout(timeout);
  }, [index]);

  // Pure billboard: keep every card parallel to the screen.
  // NOTE: an earlier version added a per-frame "edge tilt" (rotateY) here.
  // That made cards near the sphere/carousel silhouette intersect each
  // other's planes, which — combined with a coarse zIndexRange — caused the
  // visible "jumping over each other" at the edges. Do not reintroduce a
  // per-card rotation without also solving stacking order.
  useFrame((state) => {
    if (!groupRef.current) return;
    groupRef.current.lookAt(state.camera.position);
    // Every ~12 frames, a YouTube card reports how close it is to the viewer
    // (null when behind the camera or off-screen) for the preview slots.
    if (!youTubeId || !autoPreviewEnabled) return;
    frameTick.current = (frameTick.current + 1) % 12;
    if (frameTick.current !== 0) return;
    const v = groupRef.current.getWorldPosition(projected.current);
    const dist = v.distanceTo(state.camera.position);
    v.project(state.camera);
    const onScreen = v.z < 1 && Math.abs(v.x) < 0.85 && Math.abs(v.y) < 0.85;
    reportPreviewScore(item.id, onScreen && mounted && !clearing ? dist : null);
  });

  useEffect(() => {
    setComputedSize((prev) => {
      if (ytAspect) return normalizeSize(ytAspect, effectiveScale);
      const aspect = prev.width && prev.height ? prev.width / prev.height : item.aspectRatio;
      return normalizeSize(aspect, effectiveScale);
    });
  }, [effectiveScale, item.aspectRatio, ytAspect]);

  const handleSize = (width: number, height: number) => {
    // A YouTube thumbnail is always 4:3 with bars, so never size from it.
    if (ytAspect) return;
    const aspect = width && height ? width / height : undefined;
    setComputedSize(normalizeSize(aspect, effectiveScale));
  };

  const titleFont = item.titleFont || titleDefaults.font || 'Inter';
  const titleSizePx = TITLE_SIZE_PX[item.titleSize || titleDefaults.size || 'M'];
  const titleColor = item.titleColor || titleDefaults.color || '#ffffff';

  const renderMedia = () => {
    if (item.kind === 'text') {
      return (
        <div
          className="w-full h-full flex items-center justify-center text-center p-2 font-bold text-slate-800 opacity-100"
          style={{ fontFamily: `'${titleFont}', sans-serif`, fontSize: titleSizePx, color: titleColor }}
        >
          {item.text || 'Text'}
        </div>
      );
    }
    const thumb = item.fallbackPreview || item.previewUrl || item.fullUrl;

    if (showVideoFrame) {
      // Keep the still thumbnail painted UNDER the video (Drive videos start as
      // image items, so previewUrl is a real Drive thumbnail). The video fades
      // in over it once it can play — this is what removes the "blank white
      // instant" the sphere/carousel showed while the video was still buffering
      // (Masonry never flashed because it shows the frame straight away).
      return (
        <>
          {thumb && (
            <ResilientImage
              src={thumb}
              alt={item.title || 'art'}
              className="absolute inset-0 w-full h-full object-contain rounded-xl"
              loading={index < 6 ? "eager" : "lazy"}
              decoding="async"
              referrerPolicy="no-referrer"
              onLoad={(e) => { const el = e.currentTarget; handleSize(el.naturalWidth, el.naturalHeight); }}
              draggable={false}
            />
          )}
          <video
            // Animate only the first second in card space, like a lightweight
            // GIF preview. Full playback still belongs to the lightbox.
            src={`${videoPreviewSource}#t=0.1`}
            className={`absolute inset-0 w-full h-full object-contain rounded-xl transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
            playsInline
            muted
            autoPlay
            preload="metadata"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              handleSize(v.videoWidth, v.videoHeight);
              v.muted = true;
              void v.play().catch(() => undefined);
            }}
            // canplay is the reliable "first frame is decodable" signal — only
            // reveal (and (re)start) the video then, so it never shows blank.
            onCanPlay={(e) => {
              const v = e.currentTarget;
              v.muted = true;
              void v.play().catch(() => undefined);
              setLoaded(true);
            }}
            onTimeUpdate={(e) => loopVideoFirstSecond(e.currentTarget)}
            onError={() => setVideoFailed(true)}
          />
        </>
      );
    }

    if (youTubeId && ytAspect) {
      return (
        <YouTubeCard
          id={youTubeId}
          aspect={ytAspect}
          title={item.title}
          playing={ytPlaying}
          eager={index < 6}
          onPosterLoad={() => setLoaded(true)}
        />
      );
    }

    return (
      <>
        <ResilientImage
          src={thumb}
          alt={(cutout && item.alt) || item.title || 'art'}
          className={`w-full h-full object-contain ${cutout ? '' : 'rounded-xl'} ${loaded ? 'opacity-100' : 'opacity-0'}`}
          loading={index < 6 ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            const el = e.target as HTMLImageElement;
            handleSize(el.naturalWidth, el.naturalHeight);
            setLoaded(true);
          }}
          onError={() => setLoaded(true)}
          draggable={false}
        />
      </>
    );
  };

  const card = (
    <Html
      transform
      distanceFactor={12}
      // Wide z-index range so hundreds of cards each get a distinct stacking
      // level. The old [100, 0] range quantized ~300 cards into 100 levels;
      // ties at the silhouette flipped every frame as the sphere rotated —
      // the "items jump over each other" glitch. The Canvas wrapper is its
      // own stacking context (z-0), so these values can never cover the UI.
      zIndexRange={[50000, 0]}
      style={{ transform: 'translate3d(0,0,0)' }}
    >
      <div
        className={`
          relative group cursor-pointer select-none
          ${mounted && !clearing ? 'opacity-100' : 'opacity-0'}
          ${clearing ? 'scale-75 blur-[1px]' : 'scale-100'}
        `}
        onClick={(e) => {
          e.stopPropagation();
          onClick(item);
        }}
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        style={{
          width: `${computedSize.width}px`,
          height: `${computedSize.height}px`,
          transform: hovered && !clearing ? 'scale(1.1)' : 'scale(1)',
          transition: 'transform 0.2s ease-out',
        }}
      >
        <div
          title={cutout ? item.title : undefined}
          className={cutout ? 'w-full h-full' : `
            w-full h-full bg-white rounded-2xl p-2
            transition-shadow duration-300
            ${hovered && !clearing ? 'shadow-[0_20px_50px_rgba(0,0,0,0.25)] ring-2 ring-white/50' : 'shadow-lg'}
          `}
        >
          <div className={cutout ? 'w-full h-full relative' : 'w-full h-full rounded-xl overflow-hidden bg-gray-50 relative'}>
            {renderMedia()}
            {/* Loading spinner for stills only. Video cards keep their still
                thumbnail visible underneath, so a white spinner would just
                hide it and re-introduce the blank flash. */}
            {!loaded && !showVideoFrame && (
              <div className={`absolute inset-0 flex items-center justify-center ${cutout ? '' : 'bg-white/40'}`}>
                <div className="w-7 h-7 border-2 border-gray-200 border-t-slate-500 rounded-full animate-spin" />
              </div>
            )}

            {/* Play badge on video cards — playback lives in the lightbox */}
            {(showVideoFrame || item.kind === 'embed') && (
              <div className="absolute top-2 right-2 bg-black/50 p-1.5 rounded-full backdrop-blur-sm pointer-events-none">
                <svg className="w-3 h-3 text-white" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
              </div>
            )}

            {/* Title caption on hover */}
            {!cutout && item.title && (
              <div
                className={`absolute inset-x-0 bottom-0 px-2 py-1.5 bg-gradient-to-t from-black/70 to-transparent transition-opacity duration-200 pointer-events-none ${
                  hovered ? 'opacity-100' : 'opacity-0'
                }`}
              >
                <span
                  className="block truncate font-semibold leading-tight"
                  style={{ fontFamily: `'${titleFont}', sans-serif`, fontSize: `${titleSizePx}px`, color: titleColor }}
                >
                  {item.title}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </Html>
  );

  return (
    <group position={position} ref={groupRef}>
      {floatEnabled ? (
        <Float speed={1.5} rotationIntensity={0.05} floatIntensity={0.5} floatingRange={[-0.1, 0.1]}>
          {card}
        </Float>
      ) : (
        card
      )}
    </group>
  );
};

interface GallerySceneProps {
  onSelect: (item: MediaItem) => void;
  items: MediaItem[];
  clearing: boolean;
  cardScale: number;
  radiusBase: number;
  layout?: 'sphere' | 'carousel';
  titleDefaults?: TitleStyle;
}

const GalleryScene: React.FC<GallerySceneProps> = ({
  onSelect,
  items,
  clearing,
  cardScale,
  radiusBase,
  layout = 'sphere',
  titleDefaults = {},
}) => {
  // Count-aware radius: never lets a small sphereBase collapse many cards into a
  // clump (see getGalleryRadius). This is the root fix for the gallery that
  // rendered clumps/flicker and a menu that wouldn't paint.
  const radius = getGalleryRadius(items.length, radiusBase, cardScale);

  // Density-based perf gate: 200+ independent float animations cost more
  // than they add visually.
  const floatEnabled = items.length <= 200;

  const coords = useMemo(
    () =>
      layout === 'carousel'
        ? getCarouselCoordinates(items.length || 1, radius)
        : getSphereCoordinates(items.length || 1, radius),
    [items.length, radius, layout],
  );

  return (
    <>
      <ambientLight intensity={1} />
      {/* Cards are HTML, not lit meshes. An external HDR must never gate them. */}

      <group frustumCulled={false}>
        {items.map((item, i) => (
          <GalleryItem
            key={item.id}
            item={item}
            index={i}
            position={coords[i].position}
            onClick={onSelect}
            clearing={clearing}
            scale={cardScale}
            floatEnabled={floatEnabled}
            titleDefaults={titleDefaults}
          />
        ))}
      </group>

      <OrbitControls
        enablePan={false}
        enableZoom
        minDistance={Math.max(2, radius * 0.08)}
        maxDistance={Math.max(90, radius * 1.35)}
        autoRotate
        autoRotateSpeed={0.6}
        dampingFactor={0.08}
        rotateSpeed={0.55}
        zoomSpeed={4.5}
      />
    </>
  );
};

export default GalleryScene;
