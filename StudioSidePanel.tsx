import React, { useState } from 'react';
import {
  Archive,
  Check,
  Code2,
  Download,
  FileAudio,
  FolderOpen,
  Play,
  SlidersHorizontal,
  Square,
  Trash2,
  VolumeX,
} from 'lucide-react';
import { ANDROID_SOURCE_FILES, generateAndroidProjectZip } from '../audio/androidProjectGenerator';
import { triggerBlobDownload } from '../audio/storage';
import {
  DELAY_MODE_MAP,
  formatBytes,
  formatDelayMs,
  formatDuration,
  getModeDelayTimeMs,
  ImportedFileState,
  OperatingMode,
  PedalParams,
  SavedRecording,
} from '../audio/types';

export type SidePanelTab = 'recordings' | 'files' | 'android';

interface StudioSidePanelProps {
  activeTab: SidePanelTab;
  onChangeTab: (tab: SidePanelTab) => void;
  params: PedalParams;
  operatingMode: OperatingMode;
  recordings: SavedRecording[];
  playingRecordingId: string | null;
  activeCleanRecordingId: string | null;
  importedFile: ImportedFileState | null;
  isExportingFile: boolean;
  onTriggerImport: () => void;
  onPreviewFile: () => void;
  onStopPreview: () => void;
  onExportProcessedFile: () => void;
  onPlayRecording: (rec: SavedRecording) => void;
  onLoadCleanRecording: (rec: SavedRecording) => void;
  onStopRecordingPlayback: () => void;
  onDownloadRecording: (rec: SavedRecording) => void;
  onDeleteRecording: (id: string) => void;
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  onInstallPWA: () => void;
}

export const StudioSidePanel: React.FC<StudioSidePanelProps> = ({
  activeTab,
  onChangeTab,
  params,
  operatingMode,
  recordings,
  playingRecordingId,
  activeCleanRecordingId,
  importedFile,
  isExportingFile,
  onTriggerImport,
  onPreviewFile,
  onStopPreview,
  onExportProcessedFile,
  onPlayRecording,
  onLoadCleanRecording,
  onStopRecordingPlayback,
  onDownloadRecording,
  onDeleteRecording,
  isInstallable,
  isInstalled,
  isIOS,
  onInstallPWA,
}) => {
  const [selectedAndroidFile, setSelectedAndroidFile] = useState(ANDROID_SOURCE_FILES[0].path);
  const [isZipping, setIsZipping] = useState(false);
  const [zipDone, setZipDone] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  const delayMs = getModeDelayTimeMs(params.mode, params.timeNorm);
  const currentAndroidDoc =
    ANDROID_SOURCE_FILES.find((f) => f.path === selectedAndroidFile) ?? ANDROID_SOURCE_FILES[0];

  const handleDownloadAndroidZip = async () => {
    setIsZipping(true);
    try {
      const zipBlob = await generateAndroidProjectZip();
      triggerBlobDownload(zipBlob, 'TD3TDigitalDelay-Android-Source.zip');
      setZipDone(true);
      window.setTimeout(() => setZipDone(false), 3000);
    } finally {
      setIsZipping(false);
    }
  };

  return (
    <aside
      aria-label="Recordings, File Processor, and Android Source Kit"
      className="w-full rounded-[18px] bg-[#1a1f27] border border-slate-700/60 flex flex-col overflow-hidden"
    >
      {/* Segmented Tab Strip */}
      <div
        role="tablist"
        aria-label="Studio tools"
        className="grid grid-cols-3 p-1.5 gap-1 bg-[#14181f] border-b border-slate-800"
      >
        {(
          [
            { id: 'recordings', label: `Recordings (${recordings.length})` },
            { id: 'files', label: 'Audio File' },
            { id: 'android', label: 'Android Kit' },
          ] as Array<{ id: SidePanelTab; label: string }>
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChangeTab(tab.id)}
              className={`min-h-[40px] px-2 rounded-lg text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap truncate ${
                active
                  ? 'bg-[#252c37] text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Panel Body */}
      <div className="p-4 sm:p-5 flex-1 flex flex-col gap-4 studio-scroll overflow-y-auto max-h-[560px] lg:max-h-[612px]">
        {activeTab === 'recordings' && (
          <>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-white">Saved Recordings & Exports</h2>
                <p className="text-[12px] text-slate-400 mt-0.5 leading-relaxed">
                  Clean masters keep your untouched original voice separate so you can freely adjust all four echo knobs and re-export unlimited times without stacking effects.
                </p>
              </div>
              <VolumeX className="w-4 h-4 text-slate-500 shrink-0 mt-1" aria-hidden="true" />
            </div>

            {recordings.length === 0 ? (
              <div className="py-10 text-center border-t border-b border-slate-800">
                <p className="text-[13px] font-medium text-slate-300">No WAV files saved yet</p>
                <p className="text-[12px] text-slate-500 mt-1 max-w-[300px] mx-auto leading-relaxed">
                  Press <strong className="text-slate-300">RECORD</strong> to capture your clean voice silently, then press <strong className="text-slate-300">STOP</strong>. Adjust the knobs anytime and play or export with echo.
                </p>
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-slate-800/90 border-t border-slate-800/90">
                {recordings.map((rec) => {
                  const isPlaying = playingRecordingId === rec.id;
                  const isLoadedClean = activeCleanRecordingId === rec.id;
                  return (
                    <div key={rec.id} className="py-3 flex flex-col gap-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-mono font-medium text-slate-100 truncate">
                            {rec.filename}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-mono text-slate-400 tabular-nums">
                            <span
                              className={
                                rec.isCleanSource
                                  ? 'text-[#56d8fc] font-semibold'
                                  : rec.source === 'export'
                                    ? 'text-emerald-400'
                                    : 'text-slate-400'
                              }
                            >
                              {rec.isCleanSource
                                ? isLoadedClean
                                  ? 'Clean Master · Active'
                                  : 'Clean Master'
                                : rec.source === 'export'
                                  ? 'Exported WAV'
                                  : 'Legacy Rec'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatDuration(rec.durationSec)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatBytes(rec.sizeBytes)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{Math.round(rec.sampleRate / 1000)} kHz</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                            {rec.isCleanSource
                              ? 'Untouched dry voice · Plays live through current DD-3T knobs'
                              : `${DELAY_MODE_MAP[rec.mode].label} · ${formatDelayMs(rec.delayTimeMs)} · FB ${rec.feedbackPct}% · E.LVL ${rec.effectLevelPct}%`}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {rec.isCleanSource && !isLoadedClean && (
                            <button
                              type="button"
                              onClick={() => onLoadCleanRecording(rec)}
                              className="min-h-[38px] min-w-[38px] rounded-lg bg-[#182632] text-[#7adfff] hover:bg-[#233a4c] border border-[#1f5678] flex items-center justify-center transition-colors cursor-pointer"
                              aria-label={`Edit echo for ${rec.filename}`}
                              title="Load onto timeline to adjust echo knobs"
                            >
                              <SlidersHorizontal className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              isPlaying ? onStopRecordingPlayback() : onPlayRecording(rec)
                            }
                            className={`min-h-[38px] min-w-[38px] rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                              isPlaying
                                ? 'bg-blue-600 text-white'
                                : 'bg-[#252c37] text-slate-200 hover:bg-[#313a48]'
                            }`}
                            aria-label={isPlaying ? `Stop ${rec.filename}` : `Play ${rec.filename}`}
                            title={
                              isPlaying
                                ? 'Stop playback'
                                : rec.isCleanSource
                                  ? 'Play with current echo knobs'
                                  : 'Play exported WAV'
                            }
                          >
                            {isPlaying ? (
                              <Square className="w-3.5 h-3.5 fill-current" />
                            ) : (
                              <Play className="w-3.5 h-3.5 fill-current" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDownloadRecording(rec)}
                            className="min-h-[38px] min-w-[38px] rounded-lg bg-[#252c37] text-slate-200 hover:bg-[#313a48] flex items-center justify-center transition-colors cursor-pointer"
                            aria-label={`Download ${rec.filename}`}
                            title="Download WAV file"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteRecording(rec.id)}
                            className="min-h-[38px] min-w-[38px] rounded-lg bg-[#252c37] text-slate-400 hover:text-red-300 hover:bg-red-950/50 flex items-center justify-center transition-colors cursor-pointer"
                            aria-label={`Delete ${rec.filename}`}
                            title="Delete saved recording"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {activeTab === 'files' && (
          <>
            <div>
              <h2 className="text-[15px] font-semibold text-white">MP3 / WAV Processor</h2>
              <p className="text-[12px] text-slate-400 mt-0.5 leading-relaxed">
                Uses the exact same circular-buffer delay DSP engine as LIVE and silent RECORDING modes. Turn the pedal knobs while previewing to audition settings live.
              </p>
            </div>

            <button
              type="button"
              onClick={onTriggerImport}
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#252c37] hover:bg-[#2f3846] text-slate-100 border border-slate-700/80 text-[13px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <FolderOpen className="w-4 h-4 text-blue-400" />
              <span>{importedFile ? 'Choose Another MP3 / WAV File' : 'Import MP3 or WAV File'}</span>
            </button>

            {!importedFile ? (
              <div className="py-8 text-center border-t border-slate-800">
                <FileAudio className="w-7 h-7 text-slate-600 mx-auto mb-2" />
                <p className="text-[13px] text-slate-300">No audio file loaded</p>
                <p className="text-[12px] text-slate-500 mt-1">
                  Supported formats: MP3 and WAV decoded locally on your device.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-4 border-t border-slate-800 pt-4">
                <div>
                  <div className="text-[13px] font-mono font-medium text-white truncate">
                    {importedFile.name}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] font-mono text-slate-400 tabular-nums">
                    <span>{formatDuration(importedFile.durationSec)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatBytes(importedFile.sizeBytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{importedFile.sampleRate} Hz</span>
                    <span aria-hidden="true">·</span>
                    <span>{importedFile.channels === 1 ? 'Mono' : 'Stereo'}</span>
                  </div>
                </div>

                <div className="py-2.5 border-t border-b border-slate-800 text-[12px] text-slate-300 font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>{DELAY_MODE_MAP[params.mode].label}</span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>{formatDelayMs(delayMs)}</span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>FB {Math.round(params.feedback * 100)}%</span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>E.LVL {Math.round(params.effectLevel * 100)}%</span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>{params.enabled ? 'ON' : 'BYPASS'}</span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={operatingMode === 'file_preview' ? onStopPreview : onPreviewFile}
                    className={`min-h-[46px] px-3 rounded-xl text-[13px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                      operatingMode === 'file_preview'
                        ? 'bg-slate-200 text-slate-950 hover:bg-white'
                        : 'bg-[#1a479b] text-white hover:bg-[#1e4fb0]'
                    }`}
                  >
                    {operatingMode === 'file_preview' ? (
                      <>
                        <Square className="w-3.5 h-3.5 fill-current" />
                        <span>Stop Preview</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Preview Delay</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={onExportProcessedFile}
                    disabled={isExportingFile}
                    className="min-h-[46px] px-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-[13px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>{isExportingFile ? 'Rendering...' : 'Export WAV'}</span>
                  </button>
                </div>

                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Export renders offline with automatic echo tail extension and peak clipping protection, then saves the processed 16-bit PCM WAV locally and starts a download.
                </p>
              </div>
            )}
          </>
        )}

        {activeTab === 'android' && (
          <>
            <div>
              <h2 className="text-[15px] font-semibold text-white">Native Android Project (Kotlin + C++ Oboe)</h2>
              <p className="text-[12px] text-slate-400 mt-1 leading-relaxed">
                This live app runs natively in your browser with AudioWorklet DSP and offline PWA caching. Because this environment cannot run the Android SDK/NDK compiler to build an <code className="text-slate-200 font-mono">.apk</code> binary directly, you can download the complete matching Kotlin + C++ Oboe Android Studio project below.
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleDownloadAndroidZip}
                disabled={isZipping}
                className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#1a479b] hover:bg-[#1f53b5] text-white text-[13px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              >
                {zipDone ? (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Project Zip Downloaded</span>
                  </>
                ) : (
                  <>
                    <Archive className="w-4 h-4" />
                    <span>{isZipping ? 'Packaging...' : 'Download Android Studio .zip'}</span>
                  </>
                )}
              </button>

              {!isInstalled && isInstallable && (
                <button
                  type="button"
                  onClick={onInstallPWA}
                  className="min-h-[46px] px-4 rounded-xl bg-[#252c37] hover:bg-[#313b4b] border border-slate-700 text-slate-100 text-[13px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-4 h-4 text-blue-400" />
                  <span>Install Web App</span>
                </button>
              )}

              {!isInstalled && !isInstallable && isIOS && (
                <button
                  type="button"
                  onClick={() => setShowIOSGuide((s) => !s)}
                  className="min-h-[46px] px-4 rounded-xl bg-[#252c37] hover:bg-[#313b4b] border border-slate-700 text-slate-100 text-[13px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                >
                  Install on iOS
                </button>
              )}
            </div>

            {showIOSGuide && (
              <div className="p-3 rounded-lg bg-[#14181f] border border-slate-700/80 text-[12px] text-slate-300 leading-relaxed">
                Open Safari's Share menu and tap <strong>Add to Home Screen</strong> to use TD-3T offline.
              </div>
            )}

            {/* Source File Explorer */}
            <div className="border-t border-slate-800 pt-3 flex flex-col gap-2">
              <div className="flex items-center gap-2 text-[12px] font-medium text-slate-300">
                <Code2 className="w-4 h-4 text-blue-400" />
                <span>Inspect Included Source ({ANDROID_SOURCE_FILES.length} files)</span>
              </div>

              <select
                value={selectedAndroidFile}
                onChange={(e) => setSelectedAndroidFile(e.target.value)}
                aria-label="Select Android source file"
                className="w-full min-h-[42px] px-3 rounded-lg bg-[#11151b] border border-slate-700 text-[12px] font-mono text-slate-200"
              >
                {ANDROID_SOURCE_FILES.map((file) => (
                  <option key={file.path} value={file.path}>
                    {file.path}
                  </option>
                ))}
              </select>

              <p className="text-[11px] text-slate-400">{currentAndroidDoc.summary}</p>

              <pre className="p-3 rounded-lg bg-[#0d1015] border border-slate-800 text-[11px] leading-[1.55] font-mono text-slate-300 overflow-x-auto max-h-[240px] studio-scroll">
                <code>{currentAndroidDoc.content}</code>
              </pre>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
