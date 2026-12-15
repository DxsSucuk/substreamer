package expo.modules.asyncfs

import android.app.job.JobParameters
import android.app.job.JobService
import android.os.Build
import androidx.annotation.RequiresApi

/**
 * The API 34+ keep-alive: a user-initiated data transfer job that holds its
 * notification and does no work itself. It runs until JS cancels it.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class DownloadTransferJobService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    // A system retry after JS stopped wanting it, or after a process death.
    if (!DownloadKeepAlive.wanted) return false
    setNotification(
      params,
      DownloadKeepAlive.NOTIFICATION_ID,
      DownloadKeepAlive.notification(this),
      JOB_END_NOTIFICATION_POLICY_REMOVE,
    )
    running = Running(this, params)
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    running = null
    // Ask the system to retry only while JS still wants the job.
    return DownloadKeepAlive.wanted
  }

  private class Running(val service: DownloadTransferJobService, val params: JobParameters)

  companion object {
    @Volatile
    private var running: Running? = null

    fun updateEstimate(estimatedBytes: Long) {
      val current = running ?: return
      current.service.updateEstimatedNetworkBytes(
        current.params,
        DownloadKeepAlive.networkBytes(estimatedBytes),
        0,
      )
    }
  }
}
