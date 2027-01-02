#!/usr/bin/env python3
"""Inject Google Play In-App Updates (FLEXIBLE) into a Bubblewrap Android project."""

from pathlib import Path
import sys

APP_UPDATE_DEP = "implementation 'com.google.android.play:app-update:2.1.0'"

IMPORTS_BLOCK = """import android.widget.Toast;

import com.google.android.play.core.appupdate.AppUpdateManager;
import com.google.android.play.core.appupdate.AppUpdateManagerFactory;
import com.google.android.play.core.appupdate.AppUpdateOptions;
import com.google.android.play.core.install.InstallStateUpdatedListener;
import com.google.android.play.core.install.model.AppUpdateType;
import com.google.android.play.core.install.model.InstallStatus;
import com.google.android.play.core.install.model.UpdateAvailability;"""

IN_APP_UPDATE_METHODS = """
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
        }
    };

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
            });
        } catch (Throwable ignored) {
        }
    }
"""


def patch_project(project_dir: Path) -> None:
    gradle_path = project_dir / "app" / "build.gradle"
    gradle_text = gradle_path.read_text(encoding="utf-8")
    if APP_UPDATE_DEP not in gradle_text:
        anchor = "implementation 'com.google.androidbrowserhelper:androidbrowserhelper:"
        idx = gradle_text.find(anchor)
        if idx == -1:
            raise RuntimeError(f"Could not find androidbrowserhelper dependency in {gradle_path}")
        line_end = gradle_text.find("\n", idx)
        gradle_text = (
            gradle_text[: line_end + 1]
            + f"        {APP_UPDATE_DEP}\n"
            + gradle_text[line_end + 1 :]
        )
        gradle_path.write_text(gradle_text, encoding="utf-8")

    manifest_path = project_dir / "app" / "src" / "main" / "AndroidManifest.xml"
    if manifest_path.exists():
        manifest_text = manifest_path.read_text(encoding="utf-8")
        if '<activity android:name="LauncherActivity"' in manifest_text and 'android:launchMode=' not in manifest_text:
            manifest_text = manifest_text.replace(
                '<activity android:name="LauncherActivity"',
                '<activity android:name="LauncherActivity"\n            android:launchMode="singleTask"',
                1,
            )
            manifest_path.write_text(manifest_text, encoding="utf-8")

    launchers = list((project_dir / "app" / "src" / "main" / "java").rglob("LauncherActivity.java"))
    if not launchers:
        raise RuntimeError(f"No LauncherActivity.java found under {project_dir}")
    for launcher in launchers:
        src = launcher.read_text(encoding="utf-8")
        if "AppUpdateManager" in src:
            continue
        src = src.replace("import android.os.Bundle;", f"import android.os.Bundle;\n\n{IMPORTS_BLOCK}", 1)
        src = src.replace(
            "        }\n    }\n\n    @Override\n    protected Uri getLaunchingUrl()",
            "        }\n    }\n" + IN_APP_UPDATE_METHODS + "\n    @Override\n    protected Uri getLaunchingUrl()",
            1,
        )
        launcher.write_text(src, encoding="utf-8")


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("android")
    patch_project(target)
    print(f"OK: Patched Play In-App Updates in {target}")
