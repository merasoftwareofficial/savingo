package com.merasoftware.savingo.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File

class VoiceNoteModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  private val lock = Any()
  private var recorder: MediaRecorder? = null
  private var activeRecordPath: String = ""
  private var activeRecordMime: String = "audio/ogg"
  private var recordStartMs: Long = 0L

  private var player: MediaPlayer? = null
  private var activePlayPath: String = ""
  private var playEpoch: Long = 0L
  private var audioFocusRequest: AudioFocusRequest? = null
  private val audioManager: AudioManager?
    get() = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
  private val mainHandler = Handler(Looper.getMainLooper())
  private var progressRunnable: Runnable? = null

  override fun getName(): String = "VoiceNoteModule"

  private fun emitPlaybackEvent(
    path: String,
    positionMs: Int,
    durationMs: Int,
    isPlaying: Boolean,
    completed: Boolean = false,
  ) {
    if (!reactContext.hasActiveReactInstance()) return
    val payload = Arguments.createMap().apply {
      putString("path", path)
      putInt("positionMs", positionMs)
      putInt("durationMs", durationMs)
      putBoolean("isPlaying", isPlaying)
      putBoolean("completed", completed)
    }
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("VoiceNotePlaybackProgress", payload)
  }

  private fun requestAudioFocus() {
    val am = audioManager ?: return
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val attrs = AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
          .setAudioAttributes(attrs)
          .build()
        audioFocusRequest = req
        am.requestAudioFocus(req)
      } else {
        @Suppress("DEPRECATION")
        am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      }
    } catch (_: Exception) {
    }
  }

  private fun abandonAudioFocus() {
    val am = audioManager ?: return
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
        audioFocusRequest = null
      } else {
        @Suppress("DEPRECATION")
        am.abandonAudioFocus(null)
      }
    } catch (_: Exception) {
    }
  }

  private fun stopProgressLoop() {
    progressRunnable?.let { mainHandler.removeCallbacks(it) }
    progressRunnable = null
  }

  private fun startProgressLoop() {
    stopProgressLoop()
    val runnable = object : Runnable {
      override fun run() {
        var pathSnapshot = ""
        var pos = 0
        var dur = 0
        var playing = false
        synchronized(lock) {
          val mp = player ?: return
          try {
            if (mp.isPlaying) {
              pathSnapshot = activePlayPath
              pos = mp.currentPosition
              dur = mp.duration
              playing = true
            }
          } catch (_: Exception) {
            stopProgressLoop()
            return
          }
        }
        if (playing) {
          emitPlaybackEvent(pathSnapshot, pos, dur, true, false)
          mainHandler.postDelayed(this, 200L)
        }
      }
    }
    progressRunnable = runnable
    mainHandler.postDelayed(runnable, 200L)
  }

  private fun releaseRecorder() {
    val mr: MediaRecorder?
    synchronized(lock) {
      mr = recorder
      recorder = null
      activeRecordPath = ""
      recordStartMs = 0L
    }
    try {
      mr?.reset()
    } catch (_: Exception) {
    }
    try {
      mr?.release()
    } catch (_: Exception) {
    }
  }

  private fun releasePlayer(emitStop: Boolean = false) {
    stopProgressLoop()
    val mp: MediaPlayer?
    val prevPath: String
    synchronized(lock) {
      playEpoch += 1
      mp = player
      prevPath = activePlayPath
      player = null
      activePlayPath = ""
    }
    try {
      mp?.stop()
    } catch (_: Exception) {
    }
    try {
      mp?.release()
    } catch (_: Exception) {
    }
    abandonAudioFocus()
    if (emitStop && prevPath.isNotEmpty()) {
      emitPlaybackEvent(prevPath, 0, 0, false, false)
    }
  }

  @ReactMethod
  fun startRecording(outputPath: String, promise: Promise) {
    try {
      releaseRecorder()
      releasePlayer(true)

      val targetFile = File(outputPath)
      targetFile.parentFile?.mkdirs()

      val useOpus = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
      val finalPath = if (useOpus) {
        outputPath
      } else {
        outputPath.replace(Regex("\\.ogg$", RegexOption.IGNORE_CASE), ".m4a")
      }
      val finalMime = if (useOpus) "audio/ogg" else "audio/mp4"

      val mr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        MediaRecorder(reactContext)
      } else {
        @Suppress("DEPRECATION")
        MediaRecorder()
      }

      mr.setAudioSource(MediaRecorder.AudioSource.MIC)
      if (useOpus) {
        mr.setOutputFormat(MediaRecorder.OutputFormat.OGG)
        mr.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
        mr.setAudioSamplingRate(16000)
        mr.setAudioEncodingBitRate(20000)
      } else {
        mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
        mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
        mr.setAudioSamplingRate(16000)
        mr.setAudioEncodingBitRate(24000)
      }
      mr.setAudioChannels(1)
      mr.setOutputFile(finalPath)
      mr.prepare()
      mr.start()

      synchronized(lock) {
        recorder = mr
        activeRecordPath = finalPath
        activeRecordMime = finalMime
        recordStartMs = System.currentTimeMillis()
      }

      val res = Arguments.createMap().apply {
        putString("path", finalPath)
        putString("mimeType", finalMime)
      }
      promise.resolve(res)
    } catch (e: Exception) {
      releaseRecorder()
      promise.reject("RECORD_START_ERROR", e.message ?: "Failed to start recording", e)
    }
  }

  @ReactMethod
  fun stopRecording(discard: Boolean, promise: Promise) {
    val mr: MediaRecorder?
    val path: String
    val mime: String
    val elapsedMs: Int
    synchronized(lock) {
      mr = recorder
      path = activeRecordPath
      mime = activeRecordMime
      elapsedMs = if (recordStartMs > 0L) (System.currentTimeMillis() - recordStartMs).toInt() else 0
      recorder = null
      activeRecordPath = ""
      recordStartMs = 0L
    }

    if (mr == null) {
      promise.resolve(null)
      return
    }

    var stopFailed = false
    try {
      mr.stop()
    } catch (_: Exception) {
      stopFailed = true
    } finally {
      try {
        mr.release()
      } catch (_: Exception) {
      }
    }

    val file = File(path)
    if (discard) {
      try {
        if (file.exists()) file.delete()
      } catch (_: Exception) {
      }
      promise.resolve(null)
      return
    }

    val sizeBytes = if (file.exists()) file.length().toInt() else 0
    if (stopFailed || elapsedMs < 400 || sizeBytes <= 0) {
      try {
        if (file.exists()) file.delete()
      } catch (_: Exception) {
      }
      promise.reject("RECORD_TOO_SHORT", "Hold longer to record a voice note")
      return
    }

    val res = Arguments.createMap().apply {
      putString("path", path)
      putInt("durationMs", elapsedMs.coerceAtLeast(0))
      putInt("sizeBytes", sizeBytes)
      putString("mimeType", mime)
    }
    promise.resolve(res)
  }

  @ReactMethod
  fun startPlayback(path: String, promise: Promise) {
    var createdPlayer: MediaPlayer? = null
    try {
      releasePlayer(true)
      val file = File(path)
      if (!file.exists()) {
        promise.reject("FILE_NOT_FOUND", "Audio file does not exist")
        return
      }
      val expectedEpoch = synchronized(lock) { playEpoch }
      val mp = MediaPlayer().apply {
        setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build(),
        )
        setDataSource(path)
        prepare()
      }
      createdPlayer = mp

      mp.setOnCompletionListener {
        val isCurrent = synchronized(lock) { player === mp }
        if (!isCurrent) return@setOnCompletionListener
        val dur = try { mp.duration } catch (_: Exception) { 0 }
        emitPlaybackEvent(path, 0, dur, false, true)
        releasePlayer(false)
      }
      mp.setOnErrorListener { _, _, _ ->
        val isCurrent = synchronized(lock) { player === mp }
        if (isCurrent) {
          releasePlayer(true)
        }
        true
      }

      val dur = mp.duration
      val committed = synchronized(lock) {
        if (playEpoch != expectedEpoch) {
          false
        } else {
          player = mp
          activePlayPath = path
          true
        }
      }
      if (!committed) {
        try { mp.release() } catch (_: Exception) {}
        promise.resolve(Arguments.createMap().apply { putInt("durationMs", 0) })
        return
      }
      createdPlayer = null

      requestAudioFocus()
      mp.start()
      emitPlaybackEvent(path, 0, dur, true, false)
      startProgressLoop()

      val res = Arguments.createMap().apply {
        putInt("durationMs", dur)
      }
      promise.resolve(res)
    } catch (e: Exception) {
      try { createdPlayer?.release() } catch (_: Exception) {}
      releasePlayer(true)
      promise.reject("PLAYBACK_ERROR", e.message ?: "Failed to play audio", e)
    }
  }

  @ReactMethod
  fun pausePlayback(promise: Promise) {
    try {
      var eventPath = ""
      var pos = 0
      var dur = 0
      var didPause = false
      synchronized(lock) {
        val mp = player
        if (mp != null && mp.isPlaying) {
          mp.pause()
          eventPath = activePlayPath
          pos = mp.currentPosition
          dur = mp.duration
          didPause = true
        }
      }
      if (didPause) {
        stopProgressLoop()
        abandonAudioFocus()
        emitPlaybackEvent(eventPath, pos, dur, false, false)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("PAUSE_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun resumePlayback(promise: Promise) {
    try {
      var eventPath = ""
      var pos = 0
      var dur = 0
      var didResume = false
      synchronized(lock) {
        val mp = player
        if (mp != null && !mp.isPlaying) {
          requestAudioFocus()
          mp.start()
          eventPath = activePlayPath
          pos = mp.currentPosition
          dur = mp.duration
          didResume = true
        }
      }
      if (didResume) {
        emitPlaybackEvent(eventPath, pos, dur, true, false)
        startProgressLoop()
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("RESUME_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun stopPlayback(promise: Promise) {
    releasePlayer(true)
    promise.resolve(true)
  }

  @ReactMethod
  fun seekTo(positionMs: Int, promise: Promise) {
    try {
      var eventPath = ""
      var pos = 0
      var dur = 0
      var playing = false
      var didSeek = false
      synchronized(lock) {
        val mp = player
        if (mp != null) {
          mp.seekTo(positionMs.coerceIn(0, mp.duration))
          eventPath = activePlayPath
          pos = mp.currentPosition
          dur = mp.duration
          playing = mp.isPlaying
          didSeek = true
        }
      }
      if (didSeek) {
        emitPlaybackEvent(eventPath, pos, dur, playing, false)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("SEEK_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required for React Native NativeEventEmitter
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required for React Native NativeEventEmitter
  }

  override fun invalidate() {
    super.invalidate()
    releaseRecorder()
    releasePlayer(false)
  }
}
