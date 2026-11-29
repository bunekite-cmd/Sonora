import { Check, Copy, Download, ExternalLink, X } from 'lucide-react';
import React, { useState } from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
}) => {
  const { isInstallable, isInstalled, isIOS, isInIframe, install } =
    usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copied, setCopied] = useState(false);

  // Installed already, or embedded (e.g. a sandboxed preview frame): nothing to offer.
  if (isInstalled || isInIframe) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        setShowGuide(true);
      }
      return;
    }
    setShowGuide(true);
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title="Zainstaluj Sonorę na telefonie (działa offline)"
        aria-label="Zainstaluj aplikację"
        className={`${
          compact ? 'min-h-[32px] px-2 text-[11px]' : 'min-h-[34px] px-2.5 text-xs'
        } rounded-lg border border-white/10 bg-white/5 text-[#f3ead8] hover:bg-white/10 font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className={compact ? 'hidden sm:inline' : ''}>Instaluj</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-[#1E293B] bg-[#0B0E16] p-5 text-slate-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-cyan-300">
                  Zainstaluj Sonorę na telefonie
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Pełny ekran bez paska przeglądarki oraz działanie offline.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Zamknij"
                className="min-h-[32px] min-w-[32px] rounded-lg border border-[#1E293B] bg-[#101521] text-slate-300 flex items-center justify-center hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInIframe && (
              <div className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-100">
                <p className="font-medium">
                  Przeglądarka blokuje instalację wewnątrz ramki podglądu.
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/50 px-3 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Otwórz w nowej karcie</span>
                  </a>
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#1E293B] bg-[#101521] px-2.5 py-1.5 text-xs text-slate-200 hover:border-slate-500"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Skopiowano</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Kopiuj link</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            <ol className="mt-3.5 space-y-2 text-xs text-slate-300 leading-relaxed">
              {isIOS ? (
                <>
                  <li>
                    <strong className="text-slate-100">1.</strong> Otwórz
                    aplikację bezpośrednio w przeglądarce{' '}
                    <strong className="text-cyan-300">Safari</strong>.
                  </li>
                  <li>
                    <strong className="text-slate-100">2.</strong> Stuknij
                    ikonę <strong className="text-slate-100">Udostępnij</strong>{' '}
                    na dolnym pasku.
                  </li>
                  <li>
                    <strong className="text-slate-100">3.</strong> Wybierz{' '}
                    <strong className="text-emerald-300">
                      Do ekranu początkowego
                    </strong>{' '}
                    i potwierdź.
                  </li>
                </>
              ) : (
                <>
                  <li>
                    <strong className="text-slate-100">1.</strong> Otwórz
                    aplikację bezpośrednio w{' '}
                    <strong className="text-cyan-300">Chrome</strong> (poza
                    ramką edytora).
                  </li>
                  <li>
                    <strong className="text-slate-100">2.</strong> Kliknij{' '}
                    <strong className="text-slate-100">Instaluj</strong> albo
                    menu <strong className="text-slate-100">⋮</strong> w prawym
                    górnym rogu.
                  </li>
                  <li>
                    <strong className="text-slate-100">3.</strong> Wybierz{' '}
                    <strong className="text-emerald-300">
                      Zainstaluj aplikację
                    </strong>{' '}
                    (lub „Dodaj do ekranu głównego”).
                  </li>
                </>
              )}
            </ol>

            <div className="mt-4 flex flex-col gap-2">
              <a
                href="/sonora-kod.zip"
                download="sonora-kod.zip"
                className="w-full min-h-[38px] rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 flex items-center justify-center gap-1.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Pobierz cały projekt (.zip)</span>
              </a>

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="w-full min-h-[38px] rounded-lg border border-[#1E293B] bg-[#141B29] text-xs font-semibold text-slate-100 hover:bg-[#1A2233]"
              >
                Gotowe
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed top-12 right-3 z-40 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-[#0B0E16]/95 px-3 py-1.5 text-[11px] font-medium text-amber-200 shadow-lg"
    >
      <span className="h-2 w-2 rounded-full bg-amber-400" />
      <span>Tryb offline — syntezator działa lokalnie</span>
    </div>
  );
};
