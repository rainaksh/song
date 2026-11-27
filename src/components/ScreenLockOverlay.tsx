import { useEffect, useState } from 'react';
import { Delete, Eye, EyeOff, Lock, ShieldCheck, Unlock } from 'lucide-react';
import type { Track } from '../types/music';
import { formatDuration } from '../utils/format';

interface ScreenLockOverlayProps {
  locked: boolean;
  track: Track | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  queueCount: number;
  onUnlock: () => void;
}

const REQUIRED_PIN = '1234';

export function ScreenLockOverlay({
  locked,
  track,
  currentTime,
  duration,
  isPlaying,
  queueCount,
  onUnlock,
}: ScreenLockOverlayProps) {
  const [pin, setPin] = useState('');
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [pocketDim, setPocketDim] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [shake, setShake] = useState(false);

  useEffect(() => {
    if (!locked) {
      setPin('');
      setKeypadOpen(false);
      setPocketDim(false);
      setErrorMsg('');
      setShake(false);
    }
  }, [locked]);

  const submitPin = (candidate: string) => {
    if (candidate === REQUIRED_PIN) {
      setPin('');
      setErrorMsg('');
      onUnlock();
      return;
    }
    setErrorMsg('Incorrect PIN — Enter 1234 to unlock');
    setShake(true);
    setTimeout(() => {
      setShake(false);
      setPin('');
    }, 450);
  };

  const handleDigit = (digit: string) => {
    if (pin.length >= 4) return;
    const next = `${pin}${digit}`;
    setPin(next);
    setErrorMsg('');
    if (next.length === 4) {
      submitPin(next);
    }
  };

  const handleBackspace = () => {
    setPin((prev) => prev.slice(0, -1));
    setErrorMsg('');
  };

  // Block all background keyboard shortcuts while locked; allow typing 1234 on keypad
  useEffect(() => {
    if (!locked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (/^[0-9]$/.test(e.key)) {
        if (!keypadOpen) setKeypadOpen(true);
        setPin((prev) => {
          if (prev.length >= 4) return prev;
          const next = `${prev}${e.key}`;
          if (next.length === 4) {
            if (next === REQUIRED_PIN) {
              setTimeout(() => onUnlock(), 0);
            } else {
              setErrorMsg('Incorrect PIN — Enter 1234 to unlock');
              setShake(true);
              setTimeout(() => {
                setShake(false);
                setPin('');
              }, 450);
            }
          }
          return next;
        });
      } else if (e.key === 'Backspace') {
        setPin((prev) => prev.slice(0, -1));
      } else if (!keypadOpen) {
        setKeypadOpen(true);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [locked, keypadOpen, onUnlock]);

  if (!locked) return null;

  const effectiveDuration = duration || track?.duration || 0;
  const progressPercent =
    effectiveDuration > 0
      ? Math.min(100, (currentTime / effectiveDuration) * 100)
      : 0;

  return (
    <div
      className={`fixed inset-0 z-[100] select-none touch-none transition-colors duration-300 flex flex-col justify-between ${
        pocketDim
          ? 'bg-black'
          : keypadOpen
            ? 'bg-black/75 backdrop-blur-md'
            : 'bg-black/15'
      }`}
      onClick={() => {
        if (!keypadOpen) setKeypadOpen(true);
      }}
      onContextMenu={(e) => e.preventDefault()}
      role="dialog"
      aria-modal="true"
      aria-label="Screen locked. Enter PIN 1234 to unlock."
    >
      {/* Top Floating Lock Pill */}
      <div className="flex items-center justify-between p-4 sm:p-6 pointer-events-none">
        <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-black/75 border border-white/15 text-xs font-medium text-zinc-100 shadow-lg backdrop-blur-md">
          <Lock size={13} className="text-red-400" />
          <span>Screen Locked · Auto-Next {isPlaying ? 'Playing' : 'Ready'}</span>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setKeypadOpen(true);
          }}
          className="pointer-events-auto h-9 px-3.5 rounded-full bg-red-600/90 hover:bg-red-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-lg transition-colors"
        >
          <Unlock size={13} />
          <span>Unlock (PIN)</span>
        </button>
      </div>

      {/* Center PIN Unlock Pad (opens on any tap or click) */}
      {keypadOpen ? (
        <div
          className={`m-auto w-full max-w-xs mx-4 p-6 rounded-3xl bg-[#111318]/95 border border-white/[0.14] shadow-2xl text-center transition-transform ${
            shake ? 'translate-x-2' : ''
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-12 h-12 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-400 flex items-center justify-center mx-auto">
            <ShieldCheck size={24} />
          </div>

          <h2 className="font-display text-lg font-bold text-white mt-3">
            Screen Lock Active
          </h2>
          <p className="text-xs text-zinc-400 mt-1">
            Enter PIN <span className="font-mono text-zinc-200">1234</span> to unlock screen controls
          </p>

          {track && (
            <div className="mt-3 px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.06] text-left">
              <p className="text-xs font-medium text-zinc-100 truncate">{track.title}</p>
              <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                {track.artist} · {queueCount} next in auto-play
              </p>
            </div>
          )}

          {/* 4-dot PIN indicator */}
          <div className="flex items-center justify-center gap-3.5 my-5" aria-live="polite">
            {[0, 1, 2, 3].map((idx) => {
              const filled = idx < pin.length;
              return (
                <div
                  key={idx}
                  className={`w-4 h-4 rounded-full border-2 transition-all ${
                    errorMsg
                      ? 'border-rose-400 bg-rose-500/40'
                      : filled
                        ? 'border-emerald-400 bg-emerald-400 scale-110'
                        : 'border-zinc-600 bg-transparent'
                  }`}
                />
              );
            })}
          </div>

          {errorMsg && (
            <p className="text-xs font-medium text-rose-400 -mt-2 mb-3">{errorMsg}</p>
          )}

          {/* Tactile Keypad 0-9 */}
          <div className="grid grid-cols-3 gap-2.5">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                type="button"
                onClick={() => handleDigit(digit)}
                className="h-12 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] active:scale-95 text-lg font-display font-semibold text-white transition-all"
              >
                {digit}
              </button>
            ))}

            <button
              type="button"
              onClick={() => setPocketDim((d) => !d)}
              className={`h-12 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors ${
                pocketDim
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  : 'bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300'
              }`}
              title="Toggle Pocket Blackout Dim Mode"
            >
              {pocketDim ? <Eye size={15} /> : <EyeOff size={15} />}
              <span>{pocketDim ? 'Show' : 'Dim'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleDigit('0')}
              className="h-12 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] active:scale-95 text-lg font-display font-semibold text-white transition-all"
            >
              0
            </button>

            <button
              type="button"
              onClick={handleBackspace}
              className="h-12 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] active:scale-95 text-zinc-300 flex items-center justify-center transition-all"
              aria-label="Backspace digit"
            >
              <Delete size={18} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setKeypadOpen(false);
              setPin('');
              setErrorMsg('');
            }}
            className="mt-4 w-full h-10 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] text-xs font-medium text-zinc-300 transition-colors"
          >
            Hide Keypad & Keep Watching Locked
          </button>
        </div>
      ) : (
        <div className="m-auto pointer-events-none px-4 text-center">
          {pocketDim && (
            <div className="inline-flex flex-col items-center gap-2 px-5 py-4 rounded-2xl bg-white/[0.04] border border-white/[0.08]">
              <Lock size={22} className="text-zinc-400" />
              <p className="text-xs font-medium text-zinc-300">
                Pocket Lock Active · Tap anywhere to enter PIN (1234)
              </p>
            </div>
          )}
        </div>
      )}

      {/* Subtle Bottom Live Status Strip (Non-Interactive while locked) */}
      <div className="p-4 sm:p-6 pointer-events-none">
        {track && (
          <div className="max-w-md mx-auto rounded-2xl bg-black/75 border border-white/10 px-4 py-2.5 backdrop-blur-md">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="font-medium text-zinc-100 truncate">{track.title}</span>
              <span className="font-mono tabular-nums text-zinc-400 shrink-0">
                {formatDuration(currentTime)} / {formatDuration(effectiveDuration)}
              </span>
            </div>
            <div className="mt-1.5 h-1 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full bg-red-500 transition-[width] duration-200"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
