import Ionicons from '@react-native-vector-icons/ionicons/static';
import i18next from 'i18next';
import { shareAsync } from 'expo-sharing';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useTheme } from '../../hooks/useTheme';
import { useThemedAlert } from '../../hooks/useThemedAlert';
import { settingsStyles } from '../../styles/settingsStyles';
import {
  createBackup,
  exportBackupFile,
  importBackupFile,
  makeBackupIdentityKey,
  pruneBackups,
} from '../../services/backupService';
import { authStore } from '../../store/authStore';
import { backupStore } from '../../store/backupStore';
import { RestoreBackupSheet } from './RestoreBackupSheet';
import { SettingsSectionTitle } from './SettingsSectionTitle';

export function BackupRestoreCard() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { alert } = useThemedAlert();

  const autoBackupEnabled = backupStore((s) => s.autoBackupEnabled);
  const serverUrl = authStore((s) => s.serverUrl);
  const primaryServerUrl = authStore((s) => s.primaryServerUrl);
  const username = authStore((s) => s.username);
  // Primary slot: a failover is a different address, not a different server.
  const identityUrl = primaryServerUrl ?? serverUrl;
  const backupIdentityKey = identityUrl && username
    ? makeBackupIdentityKey(identityUrl, username)
    : null;
  const lastBackupTime = backupStore((s) =>
    backupIdentityKey ? s.lastBackupTimes[backupIdentityKey] ?? null : null,
  );

  const [backingUp, setBackingUp] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [restoreSheetVisible, setRestoreSheetVisible] = useState(false);

  const handleToggleAutoBackup = useCallback(() => {
    backupStore.getState().setAutoBackupEnabled(!autoBackupEnabled);
  }, [autoBackupEnabled]);

  const handleBackUpNow = useCallback(async () => {
    setBackingUp(true);
    try {
      await createBackup();
      await pruneBackups();
    } catch {
      alert(t('backupFailed'), t('backupFailedMessage'));
    } finally {
      setBackingUp(false);
    }
  }, [alert, t]);

  const handleExport = useCallback(async () => {
    setExporting(true);
    try {
      const stem = await createBackup();
      if (!stem) throw new Error('No backup written');
      await pruneBackups();
      const uri = await exportBackupFile(stem);
      await shareAsync(uri, { mimeType: 'application/gzip', dialogTitle: t('exportBackup') });
    } catch {
      alert(t('backupExportFailed'), t('backupExportFailedMessage'));
    } finally {
      setExporting(false);
    }
  }, [alert, t]);

  const handleImport = useCallback(async () => {
    setImporting(true);
    try {
      const result = await importBackupFile();
      switch (result.status) {
        case 'canceled':
          break;
        case 'imported':
          if (result.alreadyPresent) {
            alert(t('backupAlreadyImported'), t('backupImportedMessage'));
          } else if (result.visibility === 'hidden') {
            alert(t('backupImported'), t('backupImportedOtherAccount', { username: result.entry.username }));
          } else {
            alert(t('backupImported'), t('backupImportedMessage'));
          }
          break;
        case 'invalid':
          alert(t('backupImportFailed'), t('backupImportInvalid'));
          break;
        case 'newer':
          alert(t('backupImportFailed'), t('backupImportNewer'));
          break;
        case 'tooLarge':
          alert(t('backupImportFailed'), t('backupImportTooLarge'));
          break;
      }
    } catch {
      alert(t('backupImportFailed'), t('backupImportFailedMessage'));
    } finally {
      setImporting(false);
    }
  }, [alert, t]);

  return (
    <>
      <View style={settingsStyles.section}>
        <SettingsSectionTitle>{t('backupRestore')}</SettingsSectionTitle>
        <View style={[settingsStyles.card, settingsStyles.cardPadded, { backgroundColor: colors.card }]}>
          <View style={[settingsStyles.infoRow, { borderBottomColor: colors.border }]}>
            <Text style={[settingsStyles.infoLabel, { color: colors.textPrimary }]}>{t('autoBackup')}</Text>
            <Switch
              value={autoBackupEnabled}
              onValueChange={handleToggleAutoBackup}
              trackColor={{ false: colors.border, true: colors.primary }}
            />
          </View>
          <View style={[settingsStyles.infoRow, { borderBottomColor: colors.border }]}>
            <Text style={[settingsStyles.infoLabel, { color: colors.textPrimary }]}>{t('lastBackup')}</Text>
            <Text style={[settingsStyles.infoValue, { color: colors.textSecondary }]}>
              {lastBackupTime
                ? new Date(lastBackupTime).toLocaleString(i18next.language, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })
                : t('never')}
            </Text>
          </View>
          <View style={styles.buttonRow}>
            <Pressable
              onPress={handleBackUpNow}
              disabled={backingUp}
              style={({ pressed }) => [
                styles.actionButton,
                { backgroundColor: colors.primary },
                pressed && !backingUp && settingsStyles.pressed,
              ]}
            >
              {backingUp ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <Ionicons name="cloud-upload-outline" size={18} color="#fff" />
                  <Text style={styles.actionButtonText}>{t('backUp')}</Text>
                </>
              )}
            </Pressable>
            <Pressable
              onPress={() => setRestoreSheetVisible(true)}
              style={({ pressed }) => [
                styles.actionButton,
                { borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth },
                pressed && settingsStyles.pressed,
              ]}
            >
              <Ionicons name="cloud-download-outline" size={18} color={colors.textPrimary} />
              <Text style={[styles.actionButtonText, { color: colors.textPrimary }]}>{t('restore')}</Text>
            </Pressable>
          </View>
          <View style={styles.buttonRow}>
            <Pressable
              onPress={handleExport}
              disabled={exporting}
              style={({ pressed }) => [
                styles.actionButton,
                { borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth },
                pressed && !exporting && settingsStyles.pressed,
              ]}
            >
              {exporting ? (
                <ActivityIndicator size="small" color={colors.textPrimary} />
              ) : (
                <>
                  <Ionicons name="share-outline" size={18} color={colors.textPrimary} />
                  <Text style={[styles.actionButtonText, { color: colors.textPrimary }]}>{t('exportBackup')}</Text>
                </>
              )}
            </Pressable>
            <Pressable
              onPress={handleImport}
              disabled={importing}
              style={({ pressed }) => [
                styles.actionButton,
                { borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth },
                pressed && !importing && settingsStyles.pressed,
              ]}
            >
              {importing ? (
                <ActivityIndicator size="small" color={colors.textPrimary} />
              ) : (
                <>
                  <Ionicons name="folder-open-outline" size={18} color={colors.textPrimary} />
                  <Text style={[styles.actionButtonText, { color: colors.textPrimary }]}>{t('importBackup')}</Text>
                </>
              )}
            </Pressable>
          </View>
        </View>
        <Text style={[styles.description, { color: colors.textSecondary }]}>
          {Platform.OS === 'ios' ? t('backupDescriptionIos') : t('backupDescriptionAndroid')}
        </Text>
        <Text style={[styles.description, { color: colors.textSecondary }]}>
          {t('deviceNameLocationHint')}
        </Text>
      </View>

      <RestoreBackupSheet
        visible={restoreSheetVisible}
        onClose={() => setRestoreSheetVisible(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  buttonRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  actionButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 44,
    borderRadius: 10,
  },
  actionButtonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  description: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 8,
    marginHorizontal: 4,
  },
});
