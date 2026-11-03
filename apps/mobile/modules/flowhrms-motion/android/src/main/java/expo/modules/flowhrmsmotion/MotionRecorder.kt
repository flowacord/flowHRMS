package expo.modules.flowhrmsmotion

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.google.android.gms.location.ActivityRecognition
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionRequest
import com.google.android.gms.location.DetectedActivity
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/**
 * Steps, the way the phone is facing, and what the person is doing —
 * for route tracking (ROUTE-TRACKING.md §3).
 *
 * - Steps come from the step counter, a low-power chip that keeps counting
 *   while the phone sleeps. They are grouped into 2-second buckets, each with
 *   the direction the phone faced, so the server can follow a walk through a
 *   short stretch without GPS (dead reckoning).
 * - Activity (still, walking, running, cycling, in a vehicle) comes from
 *   Google Play services' activity recognition.
 *
 * Only runs between start() and stop(), which the app ties to route sharing:
 * check-in to check-out. Nothing is kept on the phone beyond what the app has
 * not yet collected with drain().
 */
object MotionRecorder : SensorEventListener {
  private const val BUCKET_MS = 2_000L
  private const val MAX_BUCKETS = 20_000
  private const val HEADING_KEEP_MS = 3 * 60_000L
  private const val PREFS = "flowhrms_motion"
  private const val ACTION = "expo.modules.flowhrmsmotion.ACTIVITY"

  private class Bucket(val start: Long) {
    var steps = 0
    var sin = 0.0
    var cos = 0.0
    var weighed = 0
  }

  private var sensorsOn = false
  private var activityOn = false
  private var lastCount: Float? = null
  private var lastCountAt = 0L
  private val buckets = ArrayDeque<Bucket>()
  private val headings = ArrayDeque<Pair<Long, Double>>()
  private val activities = ArrayDeque<Pair<Long, String>>()

  fun hasPermission(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.ACTIVITY_RECOGNITION) ==
      PackageManager.PERMISSION_GRANTED

  fun isSupported(context: Context): Boolean {
    val sm = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return false
    return sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) != null
  }

  /** Start (again) — safe to call often. False without the permission. */
  @Synchronized
  fun start(context: Context): Boolean {
    val app = context.applicationContext
    if (!hasPermission(app)) return false
    if (!sensorsOn) {
      val sm = app.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
      if (sm != null) {
        // Batched up to 10 s in the sensor hub, so a sleeping phone loses nothing.
        val latencyUs = 10_000_000
        sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)?.let {
          sensorsOn = sm.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL, latencyUs) || sensorsOn
        }
        val rotation =
          sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR) ?: sm.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR)
        rotation?.let { sensorsOn = sm.registerListener(this, it, 250_000, latencyUs) || sensorsOn }
      }
    }
    if (!activityOn) activityOn = requestActivity(app)
    return sensorsOn || activityOn
  }

  @Synchronized
  fun stop(context: Context) {
    val app = context.applicationContext
    (app.getSystemService(Context.SENSOR_SERVICE) as? SensorManager)?.unregisterListener(this)
    if (activityOn && hasPermission(app)) {
      try {
        val client = ActivityRecognition.getClient(app)
        client.removeActivityTransitionUpdates(pendingIntent(app, 0))
        client.removeActivityUpdates(pendingIntent(app, 1))
      } catch (_: SecurityException) {
      }
    }
    sensorsOn = false
    activityOn = false
    lastCount = null
    buckets.clear()
    headings.clear()
  }

  /** Finished step buckets since the last call, oldest first. */
  @Synchronized
  fun drain(): List<Map<String, Any?>> {
    val now = System.currentTimeMillis()
    val out = ArrayList<Map<String, Any?>>()
    while (buckets.isNotEmpty() && buckets.first().start + BUCKET_MS <= now) {
      val b = buckets.removeFirst()
      if (b.steps <= 0) continue
      val heading =
        if (b.weighed > 0 && hypot(b.sin, b.cos) / b.weighed >= 0.5) {
          (Math.toDegrees(atan2(b.sin, b.cos)) + 360.0) % 360.0
        } else {
          null
        }
      out.add(mapOf("at" to b.start.toDouble(), "steps" to b.steps, "headingDeg" to heading))
    }
    return out
  }

  /** What the person was doing, and since when, from `sinceMs` on (plus the state just before). */
  @Synchronized
  fun activities(context: Context, sinceMs: Long): List<Map<String, Any>> {
    if (activities.isEmpty()) {
      val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val type = prefs.getString("type", null)
      if (type != null) activities.addLast(prefs.getLong("at", 0L) to type)
    }
    val firstInside = activities.indexOfFirst { it.first >= sinceMs }
    val from = if (firstInside == -1) activities.size - 1 else maxOf(0, firstInside - 1)
    if (from < 0) return emptyList()
    return activities.toList().subList(from, activities.size).map { mapOf("at" to it.first.toDouble(), "type" to it.second) }
  }

  @Synchronized
  internal fun noteActivity(context: Context, at: Long, type: String) {
    if (activities.lastOrNull()?.second == type) return
    activities.addLast(at to type)
    while (activities.size > 500) activities.removeFirst()
    context.applicationContext
      .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      .edit()
      .putString("type", type)
      .putLong("at", at)
      .apply()
  }

  internal fun typeName(type: Int): String? =
    when (type) {
      DetectedActivity.STILL -> "still"
      DetectedActivity.WALKING, DetectedActivity.ON_FOOT -> "walking"
      DetectedActivity.RUNNING -> "running"
      DetectedActivity.ON_BICYCLE -> "cycling"
      DetectedActivity.IN_VEHICLE -> "vehicle"
      else -> null
    }

  @SuppressLint("MissingPermission")
  private fun requestActivity(app: Context): Boolean {
    if (!hasPermission(app)) return false
    return try {
      val client = ActivityRecognition.getClient(app)
      val kinds = listOf(
        DetectedActivity.STILL,
        DetectedActivity.WALKING,
        DetectedActivity.RUNNING,
        DetectedActivity.ON_BICYCLE,
        DetectedActivity.IN_VEHICLE,
      )
      val transitions = kinds.map {
        ActivityTransition.Builder()
          .setActivityType(it)
          .setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER)
          .build()
      }
      // Transitions say when it changes; the periodic reading says what it is now.
      client.requestActivityTransitionUpdates(ActivityTransitionRequest(transitions), pendingIntent(app, 0))
      client.requestActivityUpdates(20_000L, pendingIntent(app, 1))
      true
    } catch (_: SecurityException) {
      false
    }
  }

  private fun pendingIntent(app: Context, code: Int): PendingIntent {
    val intent = Intent(app, ActivityReceiver::class.java).setAction(ACTION)
    // Mutable: Play services writes the result into it.
    val flags =
      PendingIntent.FLAG_UPDATE_CURRENT or
        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
    return PendingIntent.getBroadcast(app, code, intent, flags)
  }

  // ------------------------------------------------------------- sensors

  /** A sensor event's own time, as wall-clock milliseconds. */
  private fun wallTime(event: SensorEvent): Long =
    System.currentTimeMillis() - (SystemClock.elapsedRealtimeNanos() - event.timestamp) / 1_000_000

  @Synchronized
  override fun onSensorChanged(event: SensorEvent) {
    val at = wallTime(event)
    when (event.sensor.type) {
      Sensor.TYPE_STEP_COUNTER -> {
        val count = event.values[0]
        val previous = lastCount
        val previousAt = lastCountAt
        lastCount = count
        lastCountAt = at
        if (previous == null || count <= previous) return
        addSteps(previousAt, at, (count - previous).toInt())
      }
      Sensor.TYPE_ROTATION_VECTOR, Sensor.TYPE_GAME_ROTATION_VECTOR -> {
        heading(event.values)?.let { headings.addLast(at to it) }
        while (headings.isNotEmpty() && headings.first().first < at - HEADING_KEEP_MS) headings.removeFirst()
      }
    }
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

  /** Steps counted between two readings, spread evenly over the time between them. */
  private fun addSteps(from: Long, to: Long, steps: Int) {
    // A phone can't take more than about 4 steps a second; more means the
    // readings were far apart, so cap what one reading can claim.
    val span = maxOf(BUCKET_MS / 2, to - from)
    val counted = minOf(steps, (span / 250).toInt().coerceAtLeast(1))
    val slices = maxOf(1, (span / BUCKET_MS).toInt())
    for (i in 0 until slices) {
      val share = counted / slices + (if (i < counted % slices) 1 else 0)
      if (share == 0) continue
      val at = to - span + (i * span) / slices + span / (2 * slices)
      val bucket = bucketAt(at)
      bucket.steps += share
      nearestHeading(at)?.let {
        val rad = Math.toRadians(it)
        bucket.sin += sin(rad) * share
        bucket.cos += cos(rad) * share
        bucket.weighed += share
      }
    }
  }

  private fun bucketAt(at: Long): Bucket {
    val start = at - Math.floorMod(at, BUCKET_MS)
    buckets.lastOrNull()?.let { if (it.start == start) return it }
    buckets.firstOrNull { it.start == start }?.let { return it }
    val b = Bucket(start)
    // Kept in time order: a late batch can land before the newest bucket.
    val index = buckets.indexOfFirst { it.start > start }
    if (index == -1) buckets.addLast(b) else buckets.add(index, b)
    while (buckets.size > MAX_BUCKETS) buckets.removeFirst()
    return b
  }

  private fun nearestHeading(at: Long): Double? {
    var best: Pair<Long, Double>? = null
    for (h in headings) {
      if (best == null || kotlin.math.abs(h.first - at) < kotlin.math.abs(best.first - at)) best = h
    }
    return best?.takeIf { kotlin.math.abs(it.first - at) <= 5_000 }?.second
  }

  /**
   * Which way the phone points, in degrees from north. Held flat or in a
   * hand, that is the top edge; upright in a pocket, the back. Either way it
   * is a fixed angle from the way the person walks, which the server works
   * out from the GPS on either side of a gap.
   */
  private fun heading(values: FloatArray): Double? {
    val r = FloatArray(9)
    SensorManager.getRotationMatrixFromVector(r, values)
    // Device axes in world coordinates (east, north): y = (r[1], r[4]); back = (-r[2], -r[5]).
    val yFlat = hypot(r[1].toDouble(), r[4].toDouble())
    val (east, north) =
      if (yFlat >= 0.5) r[1].toDouble() to r[4].toDouble() else -r[2].toDouble() to -r[5].toDouble()
    if (hypot(east, north) < 0.3) return null
    return (Math.toDegrees(atan2(east, north)) + 360.0) % 360.0
  }
}
