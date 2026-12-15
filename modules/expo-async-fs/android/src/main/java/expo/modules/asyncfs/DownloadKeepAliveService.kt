package expo.modules.asyncfs

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper

/**
 * The API 29-33 keep-alive: a dataSync foreground service that holds its
 * notification and does no work itself. It runs until JS stops it.
 */
class DownloadKeepAliveService : Service() {
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // startForegroundService requires startForeground even when a stop came first.
    startForeground(
      DownloadKeepAlive.NOTIFICATION_ID,
      DownloadKeepAlive.notification(this),
      ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
    )
    instance = this
    stopIfUnwanted()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun stopIfUnwanted() {
    if (DownloadKeepAlive.wanted) return
    instance = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  companion object {
    @Volatile
    private var instance: DownloadKeepAliveService? = null

    val isRunning: Boolean
      get() = instance != null

    /** Service callbacks run on the main thread; a start still pending stops itself on arrival. */
    fun requestStop() {
      Handler(Looper.getMainLooper()).post { instance?.stopIfUnwanted() }
    }
  }
}
