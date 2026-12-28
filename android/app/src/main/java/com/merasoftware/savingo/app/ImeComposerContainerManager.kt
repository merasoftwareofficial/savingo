package com.merasoftware.savingo.app

import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.facebook.react.uimanager.PixelUtil
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.ViewGroupManager
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.Event
import com.facebook.react.views.view.ReactViewGroup
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Frame-synced IME container using WindowInsetsAnimationCompat with zero debounce
 * and zero global window decor mutations. Reports exact unresized IME overlap
 * (0 on Android <=12 adjustResize windows, exact keyboard overlap on edge-to-edge).
 */
class ImeComposerContainerView(
  private val reactContext: ThemedReactContext,
) : ReactViewGroup(reactContext) {
  private var avoidEnabled = true
  private var isAnimating = false
  private var isHidingIme = false
  private var lastEmittedHeightDip = 0
  private var lastEmittedProgressDip = -1f
  private var lastImeVisible = false

  private fun isImeAnimation(animation: WindowInsetsAnimationCompat): Boolean =
    (animation.typeMask and WindowInsetsCompat.Type.ime()) != 0

  private fun computeImeOverlapPx(insets: WindowInsetsCompat): Int {
    val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    val sysBottom = insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom
    val root = rootView
    if (root == null || root.height <= 0) {
      return max(0, imeBottom - sysBottom)
    }
    val contentView = root.findViewById<View>(android.R.id.content)
    val contentBottomInWindow = if (contentView != null && contentView.height > 0) {
      val loc = IntArray(2)
      contentView.getLocationInWindow(loc)
      loc[1] + contentView.height
    } else {
      root.height
    }
    val alreadyShrunkByWindow = max(0, root.height - contentBottomInWindow)
    return max(0, imeBottom - max(sysBottom, alreadyShrunkByWindow))
  }

  private fun applyImeTranslation(overlapPx: Int) {
    translationY = if (avoidEnabled) -overlapPx.toFloat() else 0f
  }

  private fun emitSoftInputEvent(
    eventName: String,
    heightDip: Float,
    imeBottomDip: Float,
    imeVisible: Boolean,
  ) {
    val dispatcher = UIManagerHelper.getEventDispatcherForReactTag(reactContext, id) ?: return
    val surfaceId = UIManagerHelper.getSurfaceId(this)
    dispatcher.dispatchEvent(
      ImeSoftInputEvent(surfaceId, id, eventName, heightDip, imeBottomDip, imeVisible),
    )
  }

  private fun computeImeBottomDip(insets: WindowInsetsCompat, overlapPx: Int): Float {
    if (overlapPx <= 0) {
      return 0f
    }
    val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    return PixelUtil.toDIPFromPixel(max(overlapPx, imeBottom).toFloat())
  }

  private fun emitProgressIfChanged(
    overlapPx: Int,
    imeBottomDip: Float,
    imeVisible: Boolean,
  ) {
    val dip = PixelUtil.toDIPFromPixel(overlapPx.toFloat())
    if (kotlin.math.abs(dip - lastEmittedProgressDip) >= 0.5f || (dip == 0f && lastEmittedProgressDip != 0f)) {
      lastEmittedProgressDip = dip
      emitSoftInputEvent(EVENT_PROGRESS, dip, imeBottomDip, imeVisible)
    }
  }

  private val animationCallback = object : WindowInsetsAnimationCompat.Callback(
    DISPATCH_MODE_CONTINUE_ON_SUBTREE,
  ) {
    override fun onPrepare(animation: WindowInsetsAnimationCompat) {
      if (isImeAnimation(animation)) {
        isAnimating = true
      }
    }

    override fun onStart(
      animation: WindowInsetsAnimationCompat,
      bounds: WindowInsetsAnimationCompat.BoundsCompat,
    ): WindowInsetsAnimationCompat.BoundsCompat {
      if (!isImeAnimation(animation)) {
        return bounds
      }
      val rootInsets = ViewCompat.getRootWindowInsets(this@ImeComposerContainerView)
      val imeVisible = rootInsets?.isVisible(WindowInsetsCompat.Type.ime()) == true
      isHidingIme = !imeVisible
      if (imeVisible && !lastImeVisible) {
        lastImeVisible = true
        val sysBottom = rootInsets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom
        val root = rootView
        val contentView = root?.findViewById<View>(android.R.id.content)
        val alreadyShrunk = if (root != null && contentView != null && contentView.height > 0) {
          val loc = IntArray(2)
          contentView.getLocationInWindow(loc)
          max(0, root.height - (loc[1] + contentView.height))
        } else {
          0
        }
        val estOverlap = max(0, bounds.upperBound.bottom - max(sysBottom, alreadyShrunk))
        val targetDip = PixelUtil.toDIPFromPixel(estOverlap.toFloat())
        emitSoftInputEvent(EVENT_SHOWN, targetDip, targetDip, true)
      }
      return bounds
    }

    override fun onProgress(
      insets: WindowInsetsCompat,
      runningAnimations: MutableList<WindowInsetsAnimationCompat>,
    ): WindowInsetsCompat {
      if (runningAnimations.any { isImeAnimation(it) }) {
        val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
        val imeBottomPx = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val sysBottomPx = insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom
        val overlapPx = computeImeOverlapPx(insets)
        val imeShowing = imeVisible || imeBottomPx > sysBottomPx
        val imeBottomDip = if (overlapPx > 0) computeImeBottomDip(insets, overlapPx) else 0f
        applyImeTranslation(overlapPx)
        emitProgressIfChanged(overlapPx, imeBottomDip, imeShowing)
        if (isHidingIme && !imeVisible && lastImeVisible && overlapPx == 0 && imeBottomPx <= sysBottomPx) {
          lastImeVisible = false
          if (lastEmittedHeightDip != 0) {
            lastEmittedHeightDip = 0
            emitSoftInputEvent(EVENT_HEIGHT_CHANGE, 0f, 0f, false)
          }
          emitSoftInputEvent(EVENT_HIDDEN, 0f, 0f, false)
        }
      }
      return insets
    }

    override fun onEnd(animation: WindowInsetsAnimationCompat) {
      if (!isImeAnimation(animation)) {
        return
      }
      isAnimating = false
      isHidingIme = false
      val rootInsets = ViewCompat.getRootWindowInsets(this@ImeComposerContainerView) ?: return
      val imeVisible = rootInsets.isVisible(WindowInsetsCompat.Type.ime())
      val overlapPx = if (imeVisible) computeImeOverlapPx(rootInsets) else 0
      val imeBottomDip = if (imeVisible) computeImeBottomDip(rootInsets, overlapPx) else 0f
      applyImeTranslation(overlapPx)
      emitProgressIfChanged(overlapPx, imeBottomDip, imeVisible)
      val settledDip = PixelUtil.toDIPFromPixel(overlapPx.toFloat()).roundToInt()
      if (settledDip != lastEmittedHeightDip) {
        lastEmittedHeightDip = settledDip
        emitSoftInputEvent(EVENT_HEIGHT_CHANGE, settledDip.toFloat(), imeBottomDip, imeVisible)
      }
      if (imeVisible && !lastImeVisible) {
        lastImeVisible = true
        emitSoftInputEvent(EVENT_SHOWN, settledDip.toFloat(), imeBottomDip, true)
      } else if (!imeVisible && lastImeVisible) {
        lastImeVisible = false
        emitSoftInputEvent(EVENT_HIDDEN, 0f, 0f, false)
      }
    }
  }

  fun setAvoidEnabled(enabled: Boolean) {
    avoidEnabled = enabled
    if (!enabled) {
      translationY = 0f
    } else {
      val rootInsets = ViewCompat.getRootWindowInsets(this) ?: return
      val imeVisible = rootInsets.isVisible(WindowInsetsCompat.Type.ime())
      applyImeTranslation(if (imeVisible) computeImeOverlapPx(rootInsets) else 0)
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      if (!isAnimating) {
        val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
        val overlapPx = if (imeVisible) computeImeOverlapPx(insets) else 0
        val imeBottomDip = if (imeVisible) computeImeBottomDip(insets, overlapPx) else 0f
        applyImeTranslation(overlapPx)
        emitProgressIfChanged(overlapPx, imeBottomDip, imeVisible)
        val dip = PixelUtil.toDIPFromPixel(overlapPx.toFloat()).roundToInt()
        if (dip != lastEmittedHeightDip) {
          lastEmittedHeightDip = dip
          emitSoftInputEvent(EVENT_HEIGHT_CHANGE, dip.toFloat(), imeBottomDip, imeVisible)
        }
        if (imeVisible && !lastImeVisible) {
          lastImeVisible = true
          emitSoftInputEvent(EVENT_SHOWN, dip.toFloat(), imeBottomDip, true)
        } else if (!imeVisible && lastImeVisible) {
          lastImeVisible = false
          emitSoftInputEvent(EVENT_HIDDEN, 0f, 0f, false)
        }
      }
      insets
    }
    ViewCompat.setWindowInsetsAnimationCallback(this, animationCallback)
    ViewCompat.requestApplyInsets(this)
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (!hasWindowFocus) {
      return
    }
    val rootInsets = ViewCompat.getRootWindowInsets(this)
    if (rootInsets != null && !isAnimating) {
      val imeVisible = rootInsets.isVisible(WindowInsetsCompat.Type.ime())
      if (!imeVisible && lastImeVisible) {
        lastImeVisible = false
        lastEmittedHeightDip = 0
        applyImeTranslation(0)
        emitProgressIfChanged(0, 0f, false)
        emitSoftInputEvent(EVENT_HEIGHT_CHANGE, 0f, 0f, false)
        emitSoftInputEvent(EVENT_HIDDEN, 0f, 0f, false)
      }
    }
    emitSoftInputEvent(EVENT_WINDOW_FOCUS, 0f, 0f, false)
  }

  override fun onDetachedFromWindow() {
    ViewCompat.setWindowInsetsAnimationCallback(this, null)
    ViewCompat.setOnApplyWindowInsetsListener(this, null)
    isAnimating = false
    isHidingIme = false
    lastImeVisible = false
    lastEmittedProgressDip = -1f
    super.onDetachedFromWindow()
  }

  companion object {
    const val EVENT_PROGRESS = "topSoftInputProgress"
    const val EVENT_HEIGHT_CHANGE = "topSoftInputHeightChange"
    const val EVENT_SHOWN = "topSoftInputShown"
    const val EVENT_HIDDEN = "topSoftInputHidden"
    const val EVENT_WINDOW_FOCUS = "topWindowFocusGain"
  }
}

class ImeSoftInputEvent(
  surfaceId: Int,
  viewId: Int,
  private val name: String,
  private val heightDip: Float,
  private val imeBottomDip: Float,
  private val imeVisible: Boolean,
) : Event<ImeSoftInputEvent>(surfaceId, viewId) {
  override fun getEventName(): String = name

  override fun canCoalesce(): Boolean = name == ImeComposerContainerView.EVENT_PROGRESS

  override fun getEventData(): WritableMap = Arguments.createMap().apply {
    putDouble("softInputHeight", heightDip.toDouble())
    putDouble("imeBottomDip", imeBottomDip.toDouble())
    putBoolean("imeVisible", imeVisible)
  }
}

class ImeComposerContainerManager : ViewGroupManager<ImeComposerContainerView>() {
  override fun getName(): String = "ImeComposerContainer"

  override fun createViewInstance(reactContext: ThemedReactContext): ImeComposerContainerView =
    ImeComposerContainerView(reactContext)

  override fun needsCustomLayoutForChildren(): Boolean = false

  @ReactProp(name = "enabled", defaultBoolean = true)
  fun setEnabled(view: ImeComposerContainerView, enabled: Boolean) {
    view.setAvoidEnabled(enabled)
  }

  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf(
      ImeComposerContainerView.EVENT_PROGRESS to
        mutableMapOf("registrationName" to "onSoftInputProgress"),
      ImeComposerContainerView.EVENT_HEIGHT_CHANGE to
        mutableMapOf("registrationName" to "onSoftInputHeightChange"),
      ImeComposerContainerView.EVENT_SHOWN to
        mutableMapOf("registrationName" to "onSoftInputShown"),
      ImeComposerContainerView.EVENT_HIDDEN to
        mutableMapOf("registrationName" to "onSoftInputHidden"),
      ImeComposerContainerView.EVENT_WINDOW_FOCUS to
        mutableMapOf("registrationName" to "onWindowFocusGain"),
    )
}
