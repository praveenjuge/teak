package com.praveenjuge.teak.core.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/** What the device tells Teak: whether it has a network to reach the server over, and whether Teak is on screen. */
interface DeviceState {
    val online: StateFlow<Boolean>
    val foreground: StateFlow<Boolean>
}

@Singleton
class AndroidDeviceState @Inject constructor(@ApplicationContext context: Context) : DeviceState {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val _online = MutableStateFlow(connectivity.hasInternet(connectivity.activeNetwork))
    override val online: StateFlow<Boolean> = _online.asStateFlow()

    private val _foreground = MutableStateFlow(false)
    override val foreground: StateFlow<Boolean> = _foreground.asStateFlow()

    init {
        connectivity.registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                    _online.value = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                }

                override fun onLost(network: Network) {
                    _online.value = false
                }
            },
        )
        // The process lifecycle can only be watched from the main thread.
        Handler(Looper.getMainLooper()).post {
            ProcessLifecycleOwner.get().lifecycle.addObserver(
                object : DefaultLifecycleObserver {
                    override fun onStart(owner: LifecycleOwner) {
                        _foreground.value = true
                    }

                    override fun onStop(owner: LifecycleOwner) {
                        _foreground.value = false
                    }
                },
            )
        }
    }

    private fun ConnectivityManager.hasInternet(network: Network?): Boolean =
        getNetworkCapabilities(network)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
}
