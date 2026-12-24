package com.merasoftware.savingo.app

import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.facebook.react.common.MapBuilder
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
 * Frame-synced IME container for ChatComposer using WindowInsetsAnimationCompat
 * with zero debounce and zero global window decor mutations.
 */
class ImeComposerContainerView(
  private val reactContext: ThemedReactContext,
) : ReactViewGroup(reactContext) {
  private var avoidEnabled = true
  private var isAnimating = false
  private var lastEmittedHeightDip = 0

  private fun isImeAnimation(animation: WindowInsetsAnimationCompat): Boolean =
    (animation.typeMask and WindowInsetsCompat.Type.ime()) != 0

  private fun computeImeOverlapPx(insets: WindowInsetsCompat): Int {
    val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    val sysBottom = insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom
    return max(0, imeBottom - sysBottom)
  }

  private fun applyImeTranslation(overlapPx: Int) {
    translationY = if (avoidEnabled) -overlapPx.toFloat() else 0f
  }

  private fun emitSoftInputEvent(eventName: String, heightDip: Int) {
    val dispatcher = UIManagerHelper.getEventDispatcherForReactTag(reactContext, id) ?: return
    val surfaceId = UIManagerHelper.getSurfaceId(this)
    dispatcher.dispatchEvent(ImeSoftInputEvent(surfaceId, id, eventName, heightDip))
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
      val sysBottom = rootInsets?.getInsets(WindowInsetsCompat.Type.systemBars())?.bottom ?: 0
      val imeVisible = rootInsets?.isVisible(WindowInsetsCompat.Type.ime()) == true
      val targetOverlapPx = if (imeVisible) max(0, bounds.upperBound.bottom - sysBottom) else 0
      val targetDip = PixelUtil.toDIPFromPixel(targetOverlapPx.toFloat()).roundToInt()
      if (targetDip != lastEmittedHeightDip) {
        lastEmittedHeightDip = targetDip
        emitSoftInputEvent(EVENT_HEIGHT_CHANGE, targetDip)
      }
      return bounds
    }

    override fun onProgress(
      insets: WindowInsetsCompat,
      runningAnimations: MutableList<WindowInsetsAnimationCompat>,
    ): WindowInsetsCompat {
      if (runningAnimations.any { isImeAnimation(it) }) {
        applyImeTranslation(computeImeOverlapPx(insets))
      }
      return insets
    }

    override fun onEnd(animation: WindowInsetsAnimationCompat) {
      if (!isImeAnimation(animation)) {
        return
      }
      isAnimating = false
      val rootInsets = ViewCompat.getRootWindowInsets(this@ImeComposerContainerView) ?: return
      val overlapPx = computeImeOverlapPx(rootInsets)
      applyImeTranslation(overlapPx)
      val settledDip = PixelUtil.toDIPFromPixel(overlapPx.toFloat()).roundToInt()
      if (settledDip != lastEmittedHeightDip) {
        lastEmittedHeightDip = settledDip
        emitSoftInputEvent(EVENT_HEIGHT_CHANGE, settledDip)
      }
      if (overlapPx > 0) {
        emitSoftInputEvent(EVENT_SHOWN, settledDip)
      } else {
        emitSoftInputEvent(EVENT_HIDDEN, 0)
      }
    }
  }

  fun setAvoidEnabled(enabled: Boolean) {
    avoidEnabled = enabled
    if (!enabled) {
      translationY = 0f
    } else {
      val rootInsets = ViewCompat.getRootWindowInsets(this) ?: return
      applyImeTranslation(computeImeOverlapPx(rootInsets))
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      if (!isAnimating) {
        val overlapPx = computeImeOverlapPx(insets)
        applyImeTranslation(overlapPx)
        val dip = PixelUtil.toDIPFromPixel(overlapPx.toFloat()).roundToInt()
        if (dip != lastEmittedHeightDip) {
          val wasOpen = lastEmittedHeightDip > 0
          lastEmittedHeightDip = dip
          emitSoftInputEvent(EVENT_HEIGHT_CHANGE, dip)
          if (dip > 0 && !wasOpen) {
            emitSoftInputEvent(EVENT_SHOWN, dip)
          } else if (dip == 0 && wasOpen) {
            emitSoftInputEvent(EVENT_HIDDEN, 0)
          }
        }
      }
      insets
    }
    ViewCompat.setWindowInsetsAnimationCallback(this, animationCallback)
    ViewCompat.requestApplyInsets(this)
  }

  override fun onDetachedFromWindow() {
    ViewCompat.setWindowInsetsAnimationCallback(this, null)
    ViewCompat.setOnApplyWindowInsetsListener(this, null)
    isAnimating = false
    super.onDetachedFromWindow()
  }

  companion object {
    const val EVENT_HEIGHT_CHANGE = "topSoftInputHeightChange"
    const val EVENT_SHOWN = "topSoftInputShown"
    const val EVENT_HIDDEN = "topSoftInputHidden"
  }
}

class ImeSoftInputEvent(
  surfaceId: Int,
  viewId: Int,
  private val name: String,
  private val heightDip: Int,
) : Event<ImeSoftInputEvent>(surfaceId, viewId) {
  override fun getEventName(): String = name

  override fun getEventData(): WritableMap = Arguments.createMap().apply {
    putInt("softInputHeight", heightDip)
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
    MapBuilder.of(
      ImeComposerContainerView.EVENT_HEIGHT_CHANGE,
      MapBuilder.of("registrationName", "onSoftInputHeightChange"),
      ImeComposerContainerView.EVENT_SHOWN,
      MapBuilder.of("registrationName", "onSoftInputShown"),
      ImeComposerContainerView.EVENT_HIDDEN,
      MapBuilder.of("registrationName", "onSoftInputHidden"),
    )
}
