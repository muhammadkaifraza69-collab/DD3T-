import JSZip from 'jszip';

export interface AndroidSourceFile {
  path: string;
  language: 'kotlin' | 'cpp' | 'cmake' | 'xml' | 'gradle' | 'markdown';
  summary: string;
  content: string;
}

const DELAY_DSP_HEADER = `#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace td3t {

enum class DelayMode : int {
    Short = 0,   // 12.5 - 50 ms
    Medium = 1,  // 50 - 200 ms
    Long = 2,    // 200 - 800 ms
    ShortLoop = 3
};

struct DelayParams {
    bool enabled = true;
    DelayMode mode = DelayMode::Long;
    float effectLevel = 0.65f; // 0..1 wet mix over dry
    float feedback = 0.45f;    // 0..1 (capped at 0.94 internally)
    float delayMs = 380.0f;    // clamped by mode
};

/**
 * Single Source of Truth C++ Digital Delay DSP Engine.
 * Identical algorithm shared by:
 *   1. LIVE low-latency duplex Oboe monitoring
 *   2. RECORDING input-only Oboe stream (zero speaker/headphone output)
 *   3. Offline MP3/WAV file processing via JNI
 */
class DelayDspEngine {
public:
    explicit DelayDspEngine(float sampleRate = 48000.0f) {
        configure(sampleRate);
    }

    void configure(float sampleRate) {
        mSampleRate = std::max(8000.0f, sampleRate);
        mMaxDelaySamples = static_cast<size_t>(std::ceil(1.2f * mSampleRate)) + 8;
        mBufferL.assign(mMaxDelaySamples, 0.0f);
        mBufferR.assign(mMaxDelaySamples, 0.0f);
        mWriteIdx = 0;
        mLpL = 0.0f;
        mLpR = 0.0f;
        mLoopReadIdx = 0;
        mLoopHolding = false;
        mSmoothedDelaySamples = std::max(1.0f, (mParams.delayMs / 1000.0f) * mSampleRate);
        mSmoothedFeedback = clampFeedback(mParams.feedback);
        mSmoothedWet = clamp01(mParams.effectLevel);
        mSmoothedBypass = mParams.enabled ? 1.0f : 0.0f;
        updateTargets();
    }

    void setParams(const DelayParams& params) {
        const bool wasLoop = (mParams.mode == DelayMode::ShortLoop);
        mParams = params;
        const bool nowLoop = (mParams.mode == DelayMode::ShortLoop);
        updateTargets();

        if (nowLoop) {
            if (!wasLoop) mLoopHolding = false;
            if (params.enabled && !mLoopHolding) {
                mLoopHolding = true;
                mLoopLengthSamples = clampLoopLength(static_cast<size_t>(std::round(mTargetDelaySamples)));
                mLoopReadIdx = 0;
            } else if (!params.enabled) {
                mLoopHolding = false;
            }
        } else {
            mLoopHolding = false;
        }
    }

    void clear() {
        std::fill(mBufferL.begin(), mBufferL.end(), 0.0f);
        std::fill(mBufferR.begin(), mBufferR.end(), 0.0f);
        mLpL = 0.0f;
        mLpR = 0.0f;
        mLoopReadIdx = 0;
    }

    inline void processStereoSample(float inL, float inR, float& outL, float& outR) {
        constexpr float kDelaySmooth = 0.0018f;
        constexpr float kGainSmooth = 0.006f;
        constexpr float kBypassSmooth = 0.01f;
        constexpr float kDamp = 0.72f;

        mSmoothedDelaySamples += (mTargetDelaySamples - mSmoothedDelaySamples) * kDelaySmooth;
        mSmoothedFeedback += (mTargetFeedback - mSmoothedFeedback) * kGainSmooth;
        mSmoothedWet += (mTargetWet - mSmoothedWet) * kGainSmooth;
        mSmoothedBypass += ((mParams.enabled ? 1.0f : 0.0f) - mSmoothedBypass) * kBypassSmooth;

        float delayedL = 0.0f;
        float delayedR = 0.0f;
        const size_t len = mMaxDelaySamples;

        if (mParams.mode == DelayMode::ShortLoop && mLoopHolding) {
            const size_t targetLoop = clampLoopLength(static_cast<size_t>(std::round(mTargetDelaySamples)));
            if (targetLoop != mLoopLengthSamples) {
                mLoopLengthSamples = targetLoop;
                mLoopReadIdx %= mLoopLengthSamples;
            }
            const size_t readPos = (mWriteIdx + len * 2 - mLoopLengthSamples + mLoopReadIdx) % len;
            delayedL = mBufferL[readPos];
            delayedR = mBufferR[readPos];
            mLoopReadIdx = (mLoopReadIdx + 1) % mLoopLengthSamples;
        } else {
            float readPos = static_cast<float>(mWriteIdx) - mSmoothedDelaySamples;
            while (readPos < 0.0f) readPos += static_cast<float>(len);
            const size_t idx0 = static_cast<size_t>(readPos) % len;
            const size_t idx1 = (idx0 + 1) % len;
            const float frac = readPos - std::floor(readPos);

            delayedL = mBufferL[idx0] * (1.0f - frac) + mBufferL[idx1] * frac;
            delayedR = mBufferR[idx0] * (1.0f - frac) + mBufferR[idx1] * frac;

            mLpL += kDamp * (delayedL - mLpL);
            mLpR += kDamp * (delayedR - mLpR);

            mBufferL[mWriteIdx] = std::tanh((inL + mLpL * mSmoothedFeedback) * 0.95f);
            mBufferR[mWriteIdx] = std::tanh((inR + mLpR * mSmoothedFeedback) * 0.95f);
            mWriteIdx = (mWriteIdx + 1) % len;
        }

        const float wetL = delayedL * mSmoothedWet * mSmoothedBypass;
        const float wetR = delayedR * mSmoothedWet * mSmoothedBypass;

        outL = std::tanh((inL + wetL) * 0.98f);
        outR = std::tanh((inR + wetR) * 0.98f);
    }

    float getSampleRate() const { return mSampleRate; }

private:
    static float clamp01(float v) { return std::max(0.0f, std::min(1.0f, v)); }
    static float clampFeedback(float v) { return std::max(0.0f, std::min(0.94f, v * 0.94f)); }

    size_t clampLoopLength(size_t n) const {
        return std::max<size_t>(256, std::min(mMaxDelaySamples - 4, n));
    }

    void updateTargets() {
        const float ms = std::max(12.5f, std::min(1190.0f, mParams.delayMs));
        mTargetDelaySamples = std::max(1.0f, (ms / 1000.0f) * mSampleRate);
        mTargetFeedback = clampFeedback(mParams.feedback);
        mTargetWet = clamp01(mParams.effectLevel);
    }

    float mSampleRate = 48000.0f;
    size_t mMaxDelaySamples = 57608;
    std::vector<float> mBufferL;
    std::vector<float> mBufferR;
    size_t mWriteIdx = 0;

    DelayParams mParams;
    float mTargetDelaySamples = 18240.0f;
    float mSmoothedDelaySamples = 18240.0f;
    float mTargetFeedback = 0.42f;
    float mSmoothedFeedback = 0.42f;
    float mTargetWet = 0.65f;
    float mSmoothedWet = 0.65f;
    float mSmoothedBypass = 1.0f;

    float mLpL = 0.0f;
    float mLpR = 0.0f;

    bool mLoopHolding = false;
    size_t mLoopLengthSamples = 18240;
    size_t mLoopReadIdx = 0;
};

} // namespace td3t
`;

const NATIVE_LIB_CPP = `#include <jni.h>
#include <oboe/Oboe.h>
#include <android/log.h>
#include <atomic>
#include <cmath>
#include <memory>
#include <mutex>
#include <vector>
#include "DelayDspEngine.h"

#define LOG_TAG "TD3TNative"

using namespace oboe;

enum class EngineMode : int {
    Idle = 0,
    Live = 1,
    RecordingSilent = 2
};

/**
 * Hardware-isolated Oboe engine:
 * - LIVE mode opens low-latency duplex input + output streams and monitors real-time delayed audio.
 * - RECORDING mode opens ONLY an input stream (NO output stream exists at all!),
 *   processes incoming microphone frames through DelayDspEngine, and buffers processed PCM16
 *   for Kotlin's WavWriter. Speakers & headphones are guaranteed silent at the OS driver level.
 */
class NativeDelayAudioHost : public AudioStreamDataCallback, public AudioStreamErrorCallback {
public:
    NativeDelayAudioHost() : mDsp(48000.0f) {}

    ~NativeDelayAudioHost() override {
        stopAll();
    }

    void updateParams(bool enabled, int mode, float delayMs, float feedback, float effectLevel) {
        std::lock_guard<std::mutex> lock(mParamMutex);
        td3t::DelayParams p;
        p.enabled = enabled;
        p.mode = static_cast<td3t::DelayMode>(mode);
        p.delayMs = delayMs;
        p.feedback = feedback;
        p.effectLevel = effectLevel;
        mCurrentParams = p;
        mDsp.setParams(p);
    }

    bool startLive() {
        stopAll();
        std::lock_guard<std::mutex> lock(mStreamMutex);

        AudioStreamBuilder inBuilder;
        inBuilder.setDirection(Direction::Input)
            ->setPerformanceMode(PerformanceMode::LowLatency)
            ->setSharingMode(SharingMode::Exclusive)
            ->setFormat(AudioFormat::Float)
            ->setChannelCount(ChannelCount::Mono)
            ->setInputPreset(InputPreset::Unprocessed);

        if (inBuilder.openStream(mInputStream) != Result::OK) {
            return false;
        }

        const float sr = static_cast<float>(mInputStream->getSampleRate());
        {
            std::lock_guard<std::mutex> pLock(mParamMutex);
            mDsp.configure(sr);
            mDsp.setParams(mCurrentParams);
        }

        AudioStreamBuilder outBuilder;
        outBuilder.setDirection(Direction::Output)
            ->setPerformanceMode(PerformanceMode::LowLatency)
            ->setSharingMode(SharingMode::Exclusive)
            ->setFormat(AudioFormat::Float)
            ->setChannelCount(ChannelCount::Stereo)
            ->setSampleRate(mInputStream->getSampleRate())
            ->setDataCallback(this)
            ->setErrorCallback(this);

        if (outBuilder.openStream(mOutputStream) != Result::OK) {
            mInputStream->close();
            mInputStream.reset();
            return false;
        }

        mMode.store(EngineMode::Live);
        mInputStream->requestStart();
        mOutputStream->requestStart();
        return true;
    }

    bool startSilentRecording() {
        // Strictly stop LIVE monitoring first so no output stream stays alive.
        stopAll();
        std::lock_guard<std::mutex> lock(mStreamMutex);
        {
            std::lock_guard<std::mutex> rLock(mRecordMutex);
            mCapturedPcm16.clear();
        }

        AudioStreamBuilder inBuilder;
        inBuilder.setDirection(Direction::Input)
            ->setPerformanceMode(PerformanceMode::LowLatency)
            ->setSharingMode(SharingMode::Shared)
            ->setFormat(AudioFormat::Float)
            ->setChannelCount(ChannelCount::Mono)
            ->setInputPreset(InputPreset::Unprocessed)
            ->setDataCallback(this)
            ->setErrorCallback(this);

        if (inBuilder.openStream(mInputStream) != Result::OK) {
            return false;
        }

        const float sr = static_cast<float>(mInputStream->getSampleRate());
        mRecordSampleRate = mInputStream->getSampleRate();
        {
            std::lock_guard<std::mutex> pLock(mParamMutex);
            mDsp.configure(sr);
            mDsp.setParams(mCurrentParams);
        }

        // CRITICAL: mOutputStream remains nullptr during recording!
        // Hardware speaker/headphone monitoring is impossible.
        mMode.store(EngineMode::RecordingSilent);
        return mInputStream->requestStart() == Result::OK;
    }

    void stopAll() {
        mMode.store(EngineMode::Idle);
        std::lock_guard<std::mutex> lock(mStreamMutex);
        if (mOutputStream) {
            mOutputStream->requestStop();
            mOutputStream->close();
            mOutputStream.reset();
        }
        if (mInputStream) {
            mInputStream->requestStop();
            mInputStream->close();
            mInputStream.reset();
        }
    }

    int getRecordSampleRate() const { return mRecordSampleRate; }

    std::vector<int16_t> drainCapturedPcm16() {
        std::lock_guard<std::mutex> rLock(mRecordMutex);
        std::vector<int16_t> out = std::move(mCapturedPcm16);
        mCapturedPcm16.clear();
        return out;
    }

    DataCallbackResult onAudioReady(AudioStream* stream, void* audioData, int32_t numFrames) override {
        const EngineMode mode = mMode.load();
        if (mode == EngineMode::Idle) return DataCallbackResult::Stop;

        if (mode == EngineMode::RecordingSilent && stream->getDirection() == Direction::Input) {
            // Input-only callback: process mic through DSP and save to buffer. Zero audio output.
            const auto* in = static_cast<const float*>(audioData);
            std::vector<int16_t> localChunk(numFrames * 2);
            for (int32_t i = 0; i < numFrames; ++i) {
                float outL = 0.0f, outR = 0.0f;
                {
                    std::lock_guard<std::mutex> pLock(mParamMutex);
                    mDsp.processStereoSample(in[i], in[i], outL, outR);
                }
                localChunk[i * 2] = static_cast<int16_t>(std::max(-1.0f, std::min(1.0f, outL)) * 32767.0f);
                localChunk[i * 2 + 1] = static_cast<int16_t>(std::max(-1.0f, std::min(1.0f, outR)) * 32767.0f);
            }
            std::lock_guard<std::mutex> rLock(mRecordMutex);
            mCapturedPcm16.insert(mCapturedPcm16.end(), localChunk.begin(), localChunk.end());
            return DataCallbackResult::Continue;
        }

        if (mode == EngineMode::Live && stream->getDirection() == Direction::Output && mInputStream) {
            auto* out = static_cast<float*>(audioData);
            std::vector<float> inBuf(numFrames, 0.0f);
            mInputStream->read(inBuf.data(), numFrames, 0);

            std::lock_guard<std::mutex> pLock(mParamMutex);
            for (int32_t i = 0; i < numFrames; ++i) {
                float outL = 0.0f, outR = 0.0f;
                mDsp.processStereoSample(inBuf[i], inBuf[i], outL, outR);
                out[i * 2] = outL;
                out[i * 2 + 1] = outR;
            }
            return DataCallbackResult::Continue;
        }

        return DataCallbackResult::Continue;
    }

    void onErrorAfterClose(AudioStream*, Result error) override {
        __android_log_print(ANDROID_LOG_WARN, LOG_TAG, "Oboe stream error: %s", convertToText(error));
    }

    std::vector<int16_t> processOfflineStereo(const int16_t* pcmInterleaved, size_t frameCount, int sampleRate) {
        td3t::DelayDspEngine offline(static_cast<float>(sampleRate));
        td3t::DelayParams p;
        {
            std::lock_guard<std::mutex> pLock(mParamMutex);
            p = mCurrentParams;
        }
        offline.setParams(p);

        const float fb = std::min(0.94f, std::max(0.0f, p.feedback * 0.94f));
        const int repeats = p.enabled ? std::min(10, std::max(2, static_cast<int>(std::ceil(1.8f / std::max(0.08f, 1.0f - fb))))) : 0;
        const size_t tailFrames = (p.mode == td3t::DelayMode::ShortLoop)
            ? 0
            : static_cast<size_t>(std::min(8.0f, (p.delayMs / 1000.0f) * repeats) * sampleRate);
        const size_t totalFrames = frameCount + tailFrames;

        std::vector<int16_t> result(totalFrames * 2, 0);
        for (size_t i = 0; i < totalFrames; ++i) {
            const float inL = i < frameCount ? pcmInterleaved[i * 2] / 32768.0f : 0.0f;
            const float inR = i < frameCount ? pcmInterleaved[i * 2 + 1] / 32768.0f : 0.0f;
            float outL = 0.0f, outR = 0.0f;
            offline.processStereoSample(inL, inR, outL, outR);
            result[i * 2] = static_cast<int16_t>(std::max(-1.0f, std::min(1.0f, outL)) * 32767.0f);
            result[i * 2 + 1] = static_cast<int16_t>(std::max(-1.0f, std::min(1.0f, outR)) * 32767.0f);
        }
        return result;
    }

private:
    std::atomic<EngineMode> mMode{EngineMode::Idle};
    std::mutex mStreamMutex;
    std::mutex mParamMutex;
    std::mutex mRecordMutex;

    std::shared_ptr<AudioStream> mInputStream;
    std::shared_ptr<AudioStream> mOutputStream;
    td3t::DelayDspEngine mDsp;
    td3t::DelayParams mCurrentParams;
    std::vector<int16_t> mCapturedPcm16;
    int mRecordSampleRate = 48000;
};

static std::unique_ptr<NativeDelayAudioHost> gHost;

extern "C" {

JNIEXPORT void JNICALL
Java_com_tonelab_td3t_DelayAudioEngine_nativeInit(JNIEnv*, jobject) {
    if (!gHost) gHost = std::make_unique<NativeDelayAudioHost>();
}

JNIEXPORT void JNICALL
Java_com_tonelab_td3t_DelayAudioEngine_nativeUpdateParams(
    JNIEnv*, jobject, jboolean enabled, jint mode, jfloat delayMs, jfloat feedback, jfloat effectLevel) {
    if (gHost) gHost->updateParams(enabled, mode, delayMs, feedback, effectLevel);
}

JNIEXPORT jboolean JNICALL
Java_com_tonelab_td3t_DelayAudioEngine_nativeStartLive(JNIEnv*, jobject) {
    return gHost ? gHost->startLive() : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_tonelab_td3t_DelayAudioEngine_nativeStartSilentRecording(JNIEnv*, jobject) {
    return gHost ? gHost->startSilentRecording() : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_tonelab_td3t_DelayAudioEngine_nativeStopAll(JNIEnv*, jobject) {
    if (gHost) gHost->stopAll();
}

JNIEXPORT jint JNICALL
Java_com_tonelab_td3t_DelayAudioEngine_nativeGetRecordSampleRate(JNIEnv*, jobject) {
    return gHost ? gHost->getRecordSampleRate() : 48000;
}

JNIEXPORT jshortArray JNICALL
Java_com_tonelab_td3t_DelayAudioEngine_nativeDrainRecordedPcm(JNIEnv* env, jobject) {
    if (!gHost) return env->NewShortArray(0);
    auto data = gHost->drainCapturedPcm16();
    jshortArray arr = env->NewShortArray(static_cast<jsize>(data.size()));
    if (!data.empty()) {
        env->SetShortArrayRegion(arr, 0, static_cast<jsize>(data.size()), data.data());
    }
    return arr;
}

JNIEXPORT jshortArray JNICALL
Java_com_tonelab_td3t_DelayAudioEngine_nativeProcessOffline(
    JNIEnv* env, jobject, jshortArray inputStereo, jint sampleRate) {
    if (!gHost) return env->NewShortArray(0);
    const jsize len = env->GetArrayLength(inputStereo);
    std::vector<int16_t> inVec(len);
    env->GetShortArrayRegion(inputStereo, 0, len, inVec.data());
    auto outVec = gHost->processOfflineStereo(inVec.data(), static_cast<size_t>(len / 2), sampleRate);
    jshortArray outArr = env->NewShortArray(static_cast<jsize>(outVec.size()));
    env->SetShortArrayRegion(outArr, 0, static_cast<jsize>(outVec.size()), outVec.data());
    return outArr;
}

} // extern "C"
`;

const CMAKE_LISTS = `cmake_minimum_required(VERSION 3.22.1)
project("td3t_audio")

find_package(oboe REQUIRED CONFIG)

add_library(td3t_audio SHARED
    native-lib.cpp
)

target_include_directories(td3t_audio PRIVATE \${CMAKE_CURRENT_SOURCE_DIR})

target_link_libraries(td3t_audio
    oboe::oboe
    android
    log
)
`;

const WAV_WRITER_KT = `package com.tonelab.td3t

import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

object WavWriter {
    fun writeStereoPcm16(file: File, pcmInterleaved: ShortArray, sampleRate: Int) {
        val channels = 2
        val byteRate = sampleRate * channels * 2
        val dataSize = pcmInterleaved.size * 2

        RandomAccessFile(file, "rw").use { raf ->
            raf.setLength(0)
            val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
            header.put("RIFF".toByteArray(Charsets.US_ASCII))
            header.putInt(36 + dataSize)
            header.put("WAVE".toByteArray(Charsets.US_ASCII))
            header.put("fmt ".toByteArray(Charsets.US_ASCII))
            header.putInt(16) // PCM chunk size
            header.putShort(1) // PCM format
            header.putShort(channels.toShort())
            header.putInt(sampleRate)
            header.putInt(byteRate)
            header.putShort((channels * 2).toShort())
            header.putShort(16) // bits per sample
            header.put("data".toByteArray(Charsets.US_ASCII))
            header.putInt(dataSize)
            raf.write(header.array())

            val pcmBytes = ByteBuffer.allocate(dataSize).order(ByteOrder.LITTLE_ENDIAN)
            for (sample in pcmInterleaved) {
                pcmBytes.putShort(sample)
            }
            raf.write(pcmBytes.array())
        }
    }
}
`;

const DELAY_AUDIO_ENGINE_KT = `package com.tonelab.td3t

import android.content.Context
import android.media.AudioManager
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class DelayAudioEngine(private val context: Context) {
    enum class OperatingMode { IDLE, LIVE, RECORDING }

    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    var operatingMode: OperatingMode = OperatingMode.IDLE
        private set

    init {
        System.loadLibrary("td3t_audio")
        nativeInit()
    }

    fun updateParams(
        enabled: Boolean,
        modeIndex: Int,
        delayMs: Float,
        feedback: Float,
        effectLevel: Float
    ) {
        nativeUpdateParams(enabled, modeIndex, delayMs, feedback, effectLevel)
    }

    fun startLive(): Boolean {
        audioManager.mode = AudioManager.MODE_NORMAL
        val ok = nativeStartLive()
        operatingMode = if (ok) OperatingMode.LIVE else OperatingMode.IDLE
        return ok
    }

    /**
     * Starts silent recording. The native C++ layer closes any live output stream
     * and runs an input-only Oboe stream — speakers & headphones stay completely muted.
     */
    fun startSilentRecording(): Boolean {
        val ok = nativeStartSilentRecording()
        operatingMode = if (ok) OperatingMode.RECORDING else OperatingMode.IDLE
        return ok
    }

    fun stopAndFinalize(): File? {
        val wasRecording = operatingMode == OperatingMode.RECORDING
        nativeStopAll()
        operatingMode = OperatingMode.IDLE
        if (!wasRecording) return null

        val pcm = nativeDrainRecordedPcm()
        if (pcm.isEmpty()) return null
        val sampleRate = nativeGetRecordSampleRate()

        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        val outFile = File(context.getExternalFilesDir(null) ?: context.filesDir, "TD3T-REC-$stamp.wav")
        WavWriter.writeStereoPcm16(outFile, pcm, sampleRate)
        return outFile
    }

    fun processOffline(stereoPcm: ShortArray, sampleRate: Int): ShortArray {
        return nativeProcessOffline(stereoPcm, sampleRate)
    }

    private external fun nativeInit()
    private external fun nativeUpdateParams(
        enabled: Boolean, mode: Int, delayMs: Float, feedback: Float, effectLevel: Float
    )
    private external fun nativeStartLive(): Boolean
    private external fun nativeStartSilentRecording(): Boolean
    private external fun nativeStopAll()
    private external fun nativeGetRecordSampleRate(): Int
    private external fun nativeDrainRecordedPcm(): ShortArray
    private external fun nativeProcessOffline(inputStereo: ShortArray, sampleRate: Int): ShortArray
}
`;

const AUDIO_FILE_PROCESSOR_KT = `package com.tonelab.td3t

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.io.File
import java.nio.ByteOrder

object AudioFileProcessor {
    data class DecodedAudio(val stereoPcm: ShortArray, val sampleRate: Int)

    fun decodeUriToStereoPcm16(context: Context, uri: Uri): DecodedAudio {
        val extractor = MediaExtractor()
        extractor.setDataSource(context, uri, null)

        var trackIdx = -1
        var format: MediaFormat? = null
        for (i in 0 until extractor.trackCount) {
            val f = extractor.getTrackFormat(i)
            val mime = f.getString(MediaFormat.KEY_MIME) ?: continue
            if (mime.startsWith("audio/")) {
                trackIdx = i
                format = f
                break
            }
        }
        require(trackIdx >= 0 && format != null) { "No audio track found in selected file." }
        extractor.selectTrack(trackIdx)

        val mime = format.getString(MediaFormat.KEY_MIME)!!
        val sampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        val channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)

        val codec = MediaCodec.createDecoderByType(mime)
        codec.configure(format, null, null, 0)
        codec.start()

        val samples = ArrayList<Short>(sampleRate * 4)
        val info = MediaCodec.BufferInfo()
        var eos = false

        while (!eos) {
            val inIdx = codec.dequeueInputBuffer(10_000)
            if (inIdx >= 0) {
                val buf = codec.getInputBuffer(inIdx)!!
                val size = extractor.readSampleData(buf, 0)
                if (size < 0) {
                    codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                } else {
                    codec.queueInputBuffer(inIdx, 0, size, extractor.sampleTime, 0)
                    extractor.advance()
                }
            }

            val outIdx = codec.dequeueOutputBuffer(info, 10_000)
            if (outIdx >= 0) {
                val outBuf = codec.getOutputBuffer(outIdx)!!.order(ByteOrder.LITTLE_ENDIAN)
                val shortBuf = outBuf.asShortBuffer()
                if (channels == 1) {
                    while (shortBuf.hasRemaining()) {
                        val s = shortBuf.get()
                        samples.add(s)
                        samples.add(s)
                    }
                } else {
                    while (shortBuf.remaining() >= 2) {
                        samples.add(shortBuf.get())
                        samples.add(shortBuf.get())
                        repeat(channels - 2) { if (shortBuf.hasRemaining()) shortBuf.get() }
                    }
                }
                codec.releaseOutputBuffer(outIdx, false)
                if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) eos = true
            }
        }

        codec.stop()
        codec.release()
        extractor.release()
        return DecodedAudio(samples.toShortArray(), sampleRate)
    }

    fun exportDelayedWav(
        context: Context,
        engine: DelayAudioEngine,
        uri: Uri,
        baseName: String
    ): File {
        val decoded = decodeUriToStereoPcm16(context, uri)
        val processed = engine.processOffline(decoded.stereoPcm, decoded.sampleRate)
        val outFile = File(context.getExternalFilesDir(null) ?: context.filesDir, "$baseName-TD3T-delayed.wav")
        WavWriter.writeStereoPcm16(outFile, processed, decoded.sampleRate)
        return outFile
    }
}
`;

const MAIN_ACTIVITY_KT = `package com.tonelab.td3t

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import java.io.File

class MainActivity : ComponentActivity() {
    private lateinit var engine: DelayAudioEngine

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        engine = DelayAudioEngine(applicationContext)

        setContent {
            MaterialTheme {
                TD3TPedalScreen(
                    engine = engine,
                    hasMicPermission = {
                        ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
                            PackageManager.PERMISSION_GRANTED
                    }
                )
            }
        }
    }

    override fun onStop() {
        super.onStop()
        if (engine.operatingMode == DelayAudioEngine.OperatingMode.LIVE) {
            engine.stopAndFinalize()
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        engine.stopAndFinalize()
    }
}

@Composable
fun TD3TPedalScreen(
    engine: DelayAudioEngine,
    hasMicPermission: () -> Boolean
) {
    var enabled by remember { mutableStateOf(true) }
    var modeIdx by remember { mutableIntStateOf(2) } // 0=S, 1=M, 2=L, 3=LOOP
    var effectLevel by remember { mutableFloatStateOf(0.65f) }
    var feedback by remember { mutableFloatStateOf(0.45f) }
    var delayMs by remember { mutableFloatStateOf(380f) }
    var activeMode by remember { mutableStateOf(DelayAudioEngine.OperatingMode.IDLE) }
    var lastFile by remember { mutableStateOf<File?>(null) }
    var importedUri by remember { mutableStateOf<Uri?>(null) }
    var tapTimes by remember { mutableStateOf(listOf<Long>()) }

    val micPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            if (engine.startLive()) activeMode = DelayAudioEngine.OperatingMode.LIVE
        }
    }

    val filePicker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri -> importedUri = uri }

    LaunchedEffect(enabled, modeIdx, delayMs, feedback, effectLevel) {
        engine.updateParams(enabled, modeIdx, delayMs, feedback, effectLevel)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF14171C))
            .padding(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Surface(
            color = Color(0xFFECEFF4),
            shape = RoundedCornerShape(20.dp),
            modifier = Modifier.fillMaxWidth().weight(1f)
        ) {
            Column(
                modifier = Modifier.padding(16.dp).fillMaxSize(),
                verticalArrangement = Arrangement.SpaceBetween,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text("TD-3T DIGITAL DELAY", fontWeight = FontWeight.Bold, fontSize = 22.sp, color = Color(0xFF1A479B))

                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("E.LEVEL: \${(effectLevel * 100).toInt()}%", color = Color(0xFF0F172A))
                    Slider(value = effectLevel, onValueChange = { effectLevel = it })

                    Text("FEEDBACK: \${(feedback * 100).toInt()}%", color = Color(0xFF0F172A))
                    Slider(value = feedback, onValueChange = { feedback = it })

                    Text("D.TIME: \${delayMs.toInt()} ms", color = Color(0xFF0F172A))
                    Slider(value = delayMs, valueRange = 12.5f..800f, onValueChange = { delayMs = it })
                }

                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("S", "M", "L", "LOOP").forEachIndexed { idx, label ->
                        Button(
                            onClick = { modeIdx = idx },
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = if (modeIdx == idx) Color(0xFF1A479B) else Color(0xFFCBD5E1)
                            )
                        ) { Text(label, color = if (modeIdx == idx) Color.White else Color.Black) }
                    }
                }

                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Button(
                        onClick = {
                            if (activeMode == DelayAudioEngine.OperatingMode.LIVE) {
                                engine.stopAndFinalize()
                                activeMode = DelayAudioEngine.OperatingMode.IDLE
                            } else if (hasMicPermission()) {
                                if (engine.startLive()) activeMode = DelayAudioEngine.OperatingMode.LIVE
                            } else {
                                micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                            }
                        },
                        modifier = Modifier.weight(1f)
                    ) { Text(if (activeMode == DelayAudioEngine.OperatingMode.LIVE) "LIVE ON" else "LIVE") }

                    Button(
                        onClick = {
                            if (hasMicPermission() && engine.startSilentRecording()) {
                                activeMode = DelayAudioEngine.OperatingMode.RECORDING
                            } else {
                                micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                            }
                        },
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFB91C1C))
                    ) { Text(if (activeMode == DelayAudioEngine.OperatingMode.RECORDING) "REC" else "RECORD") }

                    Button(
                        onClick = {
                            lastFile = engine.stopAndFinalize() ?: lastFile
                            activeMode = DelayAudioEngine.OperatingMode.IDLE
                        },
                        modifier = Modifier.weight(1f)
                    ) { Text("STOP") }
                }

                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Button(onClick = { filePicker.launch(arrayOf("audio/*")) }, modifier = Modifier.weight(1f)) {
                        Text("IMPORT")
                    }
                    Button(onClick = {
                        val now = System.currentTimeMillis()
                        val recent = (tapTimes + now).filter { now - it < 2000L }.takeLast(4)
                        tapTimes = recent
                        if (recent.size >= 2) {
                            val avg = recent.zipWithNext { a, b -> b - a }.average().toFloat()
                            delayMs = avg.coerceIn(12.5f, 800f)
                        }
                    }, modifier = Modifier.weight(1f)) {
                        Text("TAP")
                    }
                }

                Button(
                    onClick = { enabled = !enabled },
                    modifier = Modifier.fillMaxWidth().height(92.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1F2329))
                ) {
                    Text(
                        if (enabled) "TONELAB · EFFECT ON" else "TONELAB · BYPASSED",
                        color = if (enabled) Color(0xFF60A5FA) else Color.LightGray,
                        fontWeight = FontWeight.Bold
                    )
                }

                lastFile?.let {
                    Text("Saved: \${it.name}", fontSize = 12.sp, color = Color(0xFF0F172A))
                }
            }
        }
    }
}
`;

const ANDROID_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />

    <application
        android:allowBackup="false"
        android:label="TD-3T Digital Delay"
        android:supportsRtl="true"
        android:theme="@android:style/Theme.Material.NoActionBar">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:screenOrientation="portrait">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;

const APP_BUILD_GRADLE = `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.tonelab.td3t"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.tonelab.td3t"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_shared")
            }
        }
    }

    buildFeatures {
        compose = true
        prefab = true
    }

    composeOptions {
        kotlinCompilerExtensionVersion = "1.5.14"
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
        }
    }
}

dependencies {
    implementation("com.google.oboe:oboe:1.9.0")
    implementation(platform("androidx.compose:compose-bom:2024.09.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.2")
}
`;

const SETTINGS_GRADLE = `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "TD3TDigitalDelay"
include(":app")
`;

const ROOT_BUILD_GRADLE = `plugins {
    id("com.android.application") version "8.6.1" apply false
    id("org.jetbrains.kotlin.android") version "1.9.24" apply false
}
`;

const README_MD = `# TD-3T Digital Delay — Native Android Studio Project

Complete offline-first Android project using **Kotlin + Jetpack Compose + C++ Oboe**.

## Why the APK isn't pre-compiled here
The AI Studio build runtime builds web/Node.js applications and does not include the Android SDK/NDK/Gradle toolchain. This archive gives you the full native Android Studio source project matching the exact DSP kernel running in the interactive web pedal app.

## Building & Installing the APK
1. Open **Android Studio** (Koala / Ladybug or newer) with **NDK** and **CMake** installed via SDK Manager.
2. Choose **File > Open** and select this unzipped folder.
3. Let Gradle sync (downloads \`com.google.oboe:oboe:1.9.0\` via Prefab).
4. Connect an Android phone (Android 8.0+ / API 26+) with USB debugging enabled.
5. Run **Build > Build Bundle(s) / APK(s) > Build APK(s)** or press **Run**.

## Silent Recording Guarantee
In \`native-lib.cpp\`:
- **LIVE mode** opens an Oboe duplex pair (input + output) for real-time low-latency monitoring.
- **RECORDING mode** closes any output stream and opens an **input-only Oboe stream** (\`mOutputStream == nullptr\`). It is impossible for live microphone sound to play through phone speakers or connected headphones during recording.
- **STOP** closes the mic stream, writes a valid 16-bit PCM stereo RIFF/WAVE file via \`WavWriter.kt\`, and leaves the app completely silent.

## Verification Checklist
1. Open app -> TD-3T pedal screen appears directly.
2. Press LIVE -> grant microphone permission -> hear live delay.
3. Adjust D.TIME / F.BACK / E.LEVEL / MODE / TAP -> hear immediate audio changes.
4. Turn LIVE off -> monitoring stops.
5. Press RECORD -> verify NO live mic sound comes from speaker or headphones.
6. Press STOP -> valid \`.wav\` file saved under app external files dir.
7. Press LIVE after STOP -> monitoring starts again cleanly.
8. Import MP3 or WAV -> decode via \`AudioFileProcessor\`, apply same C++ DSP kernel, export delayed WAV.
9. Turn airplane mode ON -> all recording, delay DSP, and WAV exports work offline.
`;

export const ANDROID_SOURCE_FILES: AndroidSourceFile[] = [
  {
    path: 'app/src/main/cpp/DelayDspEngine.h',
    language: 'cpp',
    summary: 'Circular delay buffer, linear interpolation, damping filter, tanh limiter, Short Loop hold',
    content: DELAY_DSP_HEADER,
  },
  {
    path: 'app/src/main/cpp/native-lib.cpp',
    language: 'cpp',
    summary: 'Oboe real-time duplex LIVE stream & input-only silent RECORDING stream + JNI bridge',
    content: NATIVE_LIB_CPP,
  },
  {
    path: 'app/src/main/cpp/CMakeLists.txt',
    language: 'cmake',
    summary: 'CMake native library build configuration linking Google Oboe via Prefab',
    content: CMAKE_LISTS,
  },
  {
    path: 'app/src/main/java/com/tonelab/td3t/DelayAudioEngine.kt',
    language: 'kotlin',
    summary: 'Kotlin audio mode state machine isolating LIVE vs silent RECORDING',
    content: DELAY_AUDIO_ENGINE_KT,
  },
  {
    path: 'app/src/main/java/com/tonelab/td3t/WavWriter.kt',
    language: 'kotlin',
    summary: 'Standard 44-byte RIFF/WAVE 16-bit PCM file writer',
    content: WAV_WRITER_KT,
  },
  {
    path: 'app/src/main/java/com/tonelab/td3t/AudioFileProcessor.kt',
    language: 'kotlin',
    summary: 'MediaExtractor/MediaCodec MP3 & WAV decoder and delayed WAV exporter',
    content: AUDIO_FILE_PROCESSOR_KT,
  },
  {
    path: 'app/src/main/java/com/tonelab/td3t/MainActivity.kt',
    language: 'kotlin',
    summary: 'Jetpack Compose direct-launch pedal interface with runtime permissions',
    content: MAIN_ACTIVITY_KT,
  },
  {
    path: 'app/src/main/AndroidManifest.xml',
    language: 'xml',
    summary: 'Audio permissions & portrait pedal launcher config',
    content: ANDROID_MANIFEST,
  },
  {
    path: 'app/build.gradle.kts',
    language: 'gradle',
    summary: 'Gradle module config with Oboe 1.9.0, CMake, and Compose',
    content: APP_BUILD_GRADLE,
  },
  {
    path: 'build.gradle.kts',
    language: 'gradle',
    summary: 'Root Android Gradle configuration',
    content: ROOT_BUILD_GRADLE,
  },
  {
    path: 'settings.gradle.kts',
    language: 'gradle',
    summary: 'Gradle repositories and app module include',
    content: SETTINGS_GRADLE,
  },
  {
    path: 'README.md',
    language: 'markdown',
    summary: 'APK build instructions, architecture notes, and 9-step QA checklist',
    content: README_MD,
  },
];

export async function generateAndroidProjectZip(): Promise<Blob> {
  const zip = new JSZip();
  const root = zip.folder('TD3TDigitalDelay-Android');
  if (!root) {
    throw new Error('Could not initialize zip archive');
  }
  for (const file of ANDROID_SOURCE_FILES) {
    root.file(file.path, file.content);
  }
  return zip.generateAsync({ type: 'blob' });
}
