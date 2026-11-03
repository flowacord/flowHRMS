package expo.modules.flowhrmsmotion

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.ActivityRecognitionResult
import com.google.android.gms.location.ActivityTransitionResult

/** Play services' word on what the person is doing: changes, and a reading every 20 s. */
class ActivityReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (ActivityTransitionResult.hasResult(intent)) {
      ActivityTransitionResult.extractResult(intent)?.transitionEvents?.forEach { event ->
        val type = MotionRecorder.typeName(event.activityType) ?: return@forEach
        // The event's own time is in elapsed-realtime nanoseconds.
        val at =
          System.currentTimeMillis() -
            (android.os.SystemClock.elapsedRealtimeNanos() - event.elapsedRealTimeNanos) / 1_000_000
        MotionRecorder.noteActivity(context, at, type)
      }
    }
    if (ActivityRecognitionResult.hasResult(intent)) {
      val result = ActivityRecognitionResult.extractResult(intent) ?: return
      val likely = result.mostProbableActivity
      if (likely.confidence < 60) return
      val type = MotionRecorder.typeName(likely.type) ?: return
      MotionRecorder.noteActivity(context, result.time, type)
    }
  }
}
