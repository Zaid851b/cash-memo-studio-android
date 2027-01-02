/*
 * Copyright 2020 Google Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package io.github.zaid851b.cashmemostudio.staging;

import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.widget.Toast;

import com.google.android.play.core.appupdate.AppUpdateManager;
import com.google.android.play.core.appupdate.AppUpdateManagerFactory;
import com.google.android.play.core.appupdate.AppUpdateOptions;
import com.google.android.play.core.install.InstallStateUpdatedListener;
import com.google.android.play.core.install.model.AppUpdateType;
import com.google.android.play.core.install.model.InstallStatus;
import com.google.android.play.core.install.model.UpdateAvailability;


public class LauncherActivity
        extends com.google.androidbrowserhelper.trusted.LauncherActivity {

    private static final int IN_APP_UPDATE_REQUEST_CODE = 38276;
    private static final long UPDATE_CHECK_COOLDOWN_MS = 6L * 60L * 60L * 1000L;

    private AppUpdateManager appUpdateManager;
    private long lastUpdateCheckMs = 0L;
    private boolean updatePromptedThisSession = false;
    private boolean appUpdatesInitialized = false;

    private final InstallStateUpdatedListener installStateListener = state -> {
        try {
            if (state.installStatus() == InstallStatus.DOWNLOADED && appUpdateManager != null) {
                Toast.makeText(
                        getApplicationContext(),
                        "App update downloaded — restarting to apply.",
                        Toast.LENGTH_SHORT
                ).show();
                appUpdateManager.completeUpdate();
            }
        } catch (Throwable ignored) {
            // Ignore non-Play or lifecycle edge errors gracefully
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Setting an orientation crashes the app due to the transparent background on Android 8.0
        // Oreo and below. We only set the orientation on Oreo and above. This only affects the
        // splash screen and Chrome will still respect the orientation.
        // See https://github.com/GoogleChromeLabs/bubblewrap/issues/496 for details.
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.O) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        } else {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!appUpdatesInitialized) {
            appUpdatesInitialized = true;
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(
                    this::initPlayInAppUpdates,
                    1500L
            );
            return;
        }
        checkPlayInAppUpdate(false);
    }

    @Override
    protected void onDestroy() {
        try {
            if (appUpdateManager != null) {
                appUpdateManager.unregisterListener(installStateListener);
            }
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }

    private void initPlayInAppUpdates() {
        try {
            appUpdateManager = AppUpdateManagerFactory.create(getApplicationContext());
            appUpdateManager.registerListener(installStateListener);
            checkPlayInAppUpdate(true);
        } catch (Throwable ignored) {
            appUpdateManager = null;
        }
    }

    private void checkPlayInAppUpdate(boolean force) {
        if (appUpdateManager == null) return;
        long now = System.currentTimeMillis();
        if (!force && (now - lastUpdateCheckMs) < UPDATE_CHECK_COOLDOWN_MS) return;
        lastUpdateCheckMs = now;
        try {
            appUpdateManager.getAppUpdateInfo().addOnSuccessListener(info -> {
                try {
                    if (info.installStatus() == InstallStatus.DOWNLOADED) {
                        appUpdateManager.completeUpdate();
                        return;
                    }
                    if (!updatePromptedThisSession
                            && info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE
                            && info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)) {
                        updatePromptedThisSession = true;
                        appUpdateManager.startUpdateFlowForResult(
                                info,
                                this,
                                AppUpdateOptions.newBuilder(AppUpdateType.FLEXIBLE).build(),
                                IN_APP_UPDATE_REQUEST_CODE
                        );
                    }
                } catch (Throwable ignored) {
                }
            }).addOnFailureListener(ignored -> {
                // Graceful fallback when sideloaded or offline
            });
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected Uri getLaunchingUrl() {
        // Get the original launch Url.
        Uri uri = super.getLaunchingUrl();

        

        return uri;
    }
}
