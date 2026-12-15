package expo.modules.asyncfs

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi

/**
 * Keeps the process running while the JS download queue has work: a user-initiated
 * data transfer job on API 34+, a dataSync foreground service on API 29-33. The JS
 * queue still does the downloading. Start it while the app is visible: the system can
 * refuse a start from the background. A failed start is logged and returns false;
 * downloads then continue unprotected.
 */
internal object DownloadKeepAlive {
  private const val TAG = "DownloadKeepAlive"
  const val JOB_ID = 0x444C4B41
  const val NOTIFICATION_ID = 0x444C4B41
  // useDownloadBackgroundNotification creates the same channel with the same settings.
  private const val CHANNEL_ID = "downloads"
  private const val CHANNEL_NAME = "Downloads"

  /** False after a process death, so a job or service the system restarts ends itself. */
  @Volatile
  var wanted = false
    private set

  @Volatile
  private var title = ""

  @Volatile
  private var body = ""

  fun start(context: Context, title: String, body: String, estimatedBytes: Long): Boolean {
    this.title = title
    this.body = body
    wanted = true
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startJob(context, estimatedBytes)
      } else {
        startService(context)
      }
    } catch (e: Exception) {
      Log.w(TAG, "Keep-alive start failed", e)
      wanted = false
      false
    }
  }

  fun stop(context: Context): Boolean {
    wanted = false
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        // Stops a running job and removes one that is scheduled but not started.
        context.getSystemService(JobScheduler::class.java).cancel(JOB_ID)
      } else {
        DownloadKeepAliveService.requestStop()
      }
      true
    } catch (e: Exception) {
      Log.w(TAG, "Keep-alive stop failed", e)
      false
    }
  }

  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun startJob(context: Context, estimatedBytes: Long): Boolean {
    val scheduler = context.getSystemService(JobScheduler::class.java)
    // Scheduling the same id again would stop a running job, so a job that is already
    // scheduled or running only gets its estimate refreshed.
    if (scheduler.getPendingJob(JOB_ID) != null) {
      DownloadTransferJobService.updateEstimate(estimatedBytes)
      return true
    }
    val job = JobInfo.Builder(JOB_ID, ComponentName(context, DownloadTransferJobService::class.java))
      .setUserInitiated(true)
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setEstimatedNetworkBytes(networkBytes(estimatedBytes), 0)
      .build()
    val result = scheduler.schedule(job)
    if (result != JobScheduler.RESULT_SUCCESS) Log.w(TAG, "Keep-alive job not scheduled: $result")
    return result == JobScheduler.RESULT_SUCCESS
  }

  private fun startService(context: Context): Boolean {
    if (DownloadKeepAliveService.isRunning) return true
    context.startForegroundService(Intent(context, DownloadKeepAliveService::class.java))
    return true
  }

  /** An empty queue has nothing to estimate yet. */
  fun networkBytes(estimatedBytes: Long): Long =
    if (estimatedBytes > 0) estimatedBytes else JobInfo.NETWORK_BYTES_UNKNOWN.toLong()

  fun notification(context: Context): Notification {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL_ID) == null) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_LOW),
      )
    }
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
    val contentIntent = launch?.let {
      PendingIntent.getActivity(
        context,
        0,
        it,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
    }
    return Notification.Builder(context, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setContentTitle(title)
      .setContentText(body)
      .setOngoing(true)
      .setContentIntent(contentIntent)
      .build()
  }
}
