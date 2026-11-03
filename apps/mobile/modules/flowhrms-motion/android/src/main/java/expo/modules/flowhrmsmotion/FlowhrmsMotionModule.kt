package expo.modules.flowhrmsmotion

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The JS side of MotionRecorder: apps/mobile/lib/motion.ts. */
class FlowhrmsMotionModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("FlowhrmsMotion")

    Function("isSupported") { MotionRecorder.isSupported(context) }
    Function("hasPermission") { MotionRecorder.hasPermission(context) }
    Function("start") { MotionRecorder.start(context) }
    Function("stop") { MotionRecorder.stop(context) }
    Function("drain") { MotionRecorder.drain() }
    Function("activities") { sinceMs: Double -> MotionRecorder.activities(context, sinceMs.toLong()) }
  }
}
