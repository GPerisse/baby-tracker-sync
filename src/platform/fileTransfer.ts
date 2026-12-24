import { Platform } from 'react-native';

const EXPORT_DIR_NAME = 'baby_tracker_exports';

async function loadNativeFileModules() {
  const [FileSystem, Sharing, DocumentPicker] = await Promise.all([
    import('expo-file-system/legacy'),
    import('expo-sharing'),
    import('expo-document-picker'),
  ]);
  return { FileSystem, Sharing, DocumentPicker };
}

function downloadWebFile(filename: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Download de arquivo indisponível neste navegador.');
  }
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1_000);
  }
}

export async function cleanupTemporaryExports(): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }
  try {
    const FileSystem = await import('expo-file-system/legacy');
    const base = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
    if (!base) return;
    const dir = `${base}${EXPORT_DIR_NAME}/`;
    const info = await FileSystem.getInfoAsync(dir);
    if (info.exists) {
      await FileSystem.deleteAsync(dir, { idempotent: true });
    }
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[FileTransfer] Falha ao limpar exportações temporárias:', err);
    }
  }
}

export async function shareTemporaryFile(input: {
  filename: string;
  content: string;
  mimeType: string;
  dialogTitle: string;
  deleteAfterShare?: boolean;
}): Promise<void> {
  if (Platform.OS === 'web') {
    downloadWebFile(input.filename, input.content, input.mimeType);
    return;
  }

  const { FileSystem, Sharing } = await loadNativeFileModules();
  const base = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  if (!base) {
    throw new Error('Nenhuma pasta disponível para salvar o arquivo.');
  }
  const dir = `${base}${EXPORT_DIR_NAME}/`;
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
      await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch((err: unknown) => {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[FileTransfer] Falha ao remover arquivo temporário:', err);
        }
      });
    }
  }
}

export async function pickBackupArchiveFile(): Promise<{
  name: string;
  uri: string;
  content: string;
} | null> {
  if (Platform.OS === 'web') {
    throw new Error('A restauração de arquivos locais fica disponível no aplicativo instalado no Android.');
  }

  const { FileSystem, DocumentPicker } = await loadNativeFileModules();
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
