import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

const EXPORT_DIR_NAME = 'baby_tracker_exports';

function getExportDir(): string {
  const base = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  if (!base) {
    throw new Error('Nenhuma pasta disponível para salvar o arquivo.');
  }
  return `${base}${EXPORT_DIR_NAME}/`;
}

export async function cleanupTemporaryExports(): Promise<void> {
  try {
    const dir = getExportDir();
    const info = await FileSystem.getInfoAsync(dir);
    if (info.exists) {
      await FileSystem.deleteAsync(dir, { idempotent: true });
    }
  } catch {
    // Best-effort cleanup on startup.
  }
}

export async function shareTemporaryFile(input: {
  filename: string;
  content: string;
  mimeType: string;
  dialogTitle: string;
  deleteAfterShare?: boolean;
}): Promise<void> {
  const dir = getExportDir();
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const fileUri = `${dir}${input.filename}`;
  await FileSystem.writeAsStringAsync(fileUri, input.content, {
    encoding: FileSystem.EncodingType.UTF8,
  });

  try {
    const canShare = await Sharing.isAvailableAsync();
    if (!canShare) {
      throw new Error('O compartilhamento não está disponível neste aparelho.');
    }
    await Sharing.shareAsync(fileUri, {
      mimeType: input.mimeType,
      dialogTitle: input.dialogTitle,
    });
  } finally {
    if (input.deleteAfterShare ?? true) {
      await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
    }
  }
}

export async function pickBackupArchiveFile(): Promise<{
  name: string;
  uri: string;
  content: string;
} | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'application/octet-stream', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });

  if (result.canceled || !result.assets || result.assets.length === 0) {
    return null;
  }

  const asset = result.assets[0];
  const content = await FileSystem.readAsStringAsync(asset.uri, {
    encoding: FileSystem.EncodingType.UTF8,
  });

  return {
    name: asset.name,
    uri: asset.uri,
    content,
  };
}
