const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Exclude the live SQLite database from automatic unencrypted OS cloud backups.
 */
module.exports = function withDisableAutoBackup(config) {
  return withAndroidManifest(config, (modConfig) => {
    const app = modConfig.modResults.manifest.application?.[0];
    if (app) {
      app.$['android:allowBackup'] = 'false';
      app.$['android:fullBackupContent'] = 'false';
    }
    return modConfig;
  });
};
