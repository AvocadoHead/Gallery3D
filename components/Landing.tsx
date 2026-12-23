import React from 'react';
import { Session } from '@supabase/supabase-js';

interface LandingProps {
  session: Session | null;
  /** Open the builder on the guided first-gallery flow. */
  onBuild: () => void;
  /** Go to the Explore page. */
  onExplore: () => void;
  /** Dismiss the landing and switch to the full gallery view. */
  onDemo: () => void;
}

/**
 * The landing is a caption, not a page. The live gallery behind it is the
 * pitch, so nothing covers it: no scrim, no blur, no cards. The root lets
 * every pointer event through to the 3D scene; only the caption block in the
 * corner takes clicks.
 */
const Landing: React.FC<LandingProps> = ({ session, onBuild, onExplore, onDemo }) => {
  return (
    <div className="pointer-events-none fixed inset-0 z-[120]">
      <section
        className="landing-caption pointer-events-auto absolute bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-[max(1.25rem,env(safe-area-inset-left))] right-[max(1.25rem,env(safe-area-inset-right))] max-w-[26rem] sm:bottom-[max(2.5rem,env(safe-area-inset-bottom))] sm:left-[max(2.5rem,env(safe-area-inset-left))] sm:right-auto"
      >
        <h1 className="landing-rise text-[clamp(2.6rem,6vw,4.25rem)] font-light leading-[0.9] tracking-[-0.06em] text-slate-900">
          Aether
        </h1>
        <p className="landing-rise mt-3 max-w-[22rem] text-[15px] leading-6 text-slate-600" style={{ animationDelay: '90ms' }}>
          Paste links to your images and videos. They become a gallery like this one, with one link to share.
        </p>

        <nav className="landing-rise mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm" style={{ animationDelay: '180ms' }}>
          <button onClick={onBuild} className="landing-link text-slate-900">
            Build a gallery <span aria-hidden>→</span>
          </button>
          <button onClick={onExplore} className="landing-link text-slate-600 hover:text-slate-900">
            Explore galleries
          </button>
          <button onClick={onDemo} className="landing-link text-slate-400 hover:text-slate-700">
            Hide this
          </button>
        </nav>

        {session && (
          <p className="landing-rise mt-4 text-xs leading-5 text-slate-400" style={{ animationDelay: '240ms' }}>
            Signed in as {session.user.email}. Your galleries are in the menu.
          </p>
        )}
      </section>
    </div>
  );
};

export default Landing;
