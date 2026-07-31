import { randomUUID } from "node:crypto";
import { open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface AtomicWritableFile {
  write(contents: string): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface AtomicFileOperations {
  openTemporary(path: string): Promise<AtomicWritableFile>;
  rename(source: string, target: string): Promise<void>;
  remove(path: string): Promise<void>;
}

function temporaryPath(targetPath: string): string {
  return join(
    dirname(targetPath),
    `.${basename(targetPath)}.${randomUUID()}.tmp`,
  );
}

type StoredTextFile =
  | { readonly exists: false }
  | { readonly contents: string; readonly exists: true };

function fileSystemErrorCode(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return undefined;
}

export const nodeAtomicFileOperations: AtomicFileOperations = Object.freeze({
  async openTemporary(path: string): Promise<AtomicWritableFile> {
    const handle = await open(path, "wx", 0o600);
    return {
      write: (contents) => handle.writeFile(contents, "utf8"),
      sync: () => handle.sync(),
      close: () => handle.close(),
    };
  },
  rename,
  remove: unlink,
});

async function removeTemporaryFile(
  path: string,
  operations: AtomicFileOperations,
): Promise<void> {
  try {
    await operations.remove(path);
  } catch (error) {
    if (fileSystemErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

function throwFailures(failures: readonly unknown[]): never {
  if (failures.length === 1) {
    throw failures[0];
  }
  throw new AggregateError(
    failures,
    "Atomic file write and cleanup both failed.",
  );
}

async function prepareTemporaryTextFile(
  targetPath: string,
  contents: string,
  operations: AtomicFileOperations,
): Promise<string> {
  const siblingTemporaryPath = temporaryPath(targetPath);
  const failures: unknown[] = [];
  let handle: AtomicWritableFile | undefined;
  let temporaryFileCreated = false;

  try {
    handle = await operations.openTemporary(siblingTemporaryPath);
    temporaryFileCreated = true;
  } catch (error) {
    failures.push(error);
  }

  if (handle !== undefined) {
    try {
      await handle.write(contents);
      await handle.sync();
    } catch (error) {
      failures.push(error);
    }
    try {
      await handle.close();
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length > 0) {
    if (temporaryFileCreated) {
      try {
        await removeTemporaryFile(siblingTemporaryPath, operations);
      } catch (error) {
        failures.push(error);
      }
    }
    throwFailures(failures);
  }

  return siblingTemporaryPath;
}

async function readStoredTextFile(path: string): Promise<StoredTextFile> {
  try {
    return { contents: await readFile(path, "utf8"), exists: true };
  } catch (error) {
    if (fileSystemErrorCode(error) === "ENOENT") {
      return { exists: false };
    }
    throw error;
  }
}

async function readPriorFirstFileFromPair(
  firstPath: string,
  secondPath: string,
): Promise<string | undefined> {
  const [first, second] = await Promise.all([
    readStoredTextFile(firstPath),
    readStoredTextFile(secondPath),
  ]);
  if (!first.exists && !second.exists) {
    return undefined;
  }
  if (!first.exists || !second.exists) {
    throw new Error("Atomic text file pair is incomplete.");
  }
  return first.contents;
}

export async function writeTextFileAtomically(
  targetPath: string,
  contents: string,
  operations: AtomicFileOperations = nodeAtomicFileOperations,
): Promise<void> {
  const siblingTemporaryPath = await prepareTemporaryTextFile(
    targetPath,
    contents,
    operations,
  );
  const failures: unknown[] = [];
  let renamed = false;

  try {
    await operations.rename(siblingTemporaryPath, targetPath);
    renamed = true;
  } catch (error) {
    failures.push(error);
  }

  if (!renamed) {
    try {
      await removeTemporaryFile(siblingTemporaryPath, operations);
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length > 0) {
    throwFailures(failures);
  }
}

export async function writeTextFilePairAtomically(
  firstTargetPath: string,
  firstContents: string,
  secondTargetPath: string,
  secondContents: string,
  operations: AtomicFileOperations = nodeAtomicFileOperations,
): Promise<void> {
  const priorFirstContents = await readPriorFirstFileFromPair(
    firstTargetPath,
    secondTargetPath,
  );
  const failures: unknown[] = [];
  let firstTemporaryPath: string | undefined;
  let secondTemporaryPath: string | undefined;
  let firstPublished = false;

  try {
    firstTemporaryPath = await prepareTemporaryTextFile(
      firstTargetPath,
      firstContents,
      operations,
    );
    secondTemporaryPath = await prepareTemporaryTextFile(
      secondTargetPath,
      secondContents,
      operations,
    );
  } catch (error) {
    failures.push(error);
  }

  if (failures.length === 0) {
    try {
      if (firstTemporaryPath === undefined) {
        throw new Error("First temporary report file is unavailable.");
      }
      await operations.rename(firstTemporaryPath, firstTargetPath);
      firstPublished = true;
      if (secondTemporaryPath === undefined) {
        throw new Error("Second temporary report file is unavailable.");
      }
      await operations.rename(secondTemporaryPath, secondTargetPath);
      return;
    } catch (error) {
      failures.push(error);
    }
  }

  if (firstPublished) {
    try {
      if (priorFirstContents === undefined) {
        await removeTemporaryFile(firstTargetPath, operations);
      } else {
        await writeTextFileAtomically(
          firstTargetPath,
          priorFirstContents,
          operations,
        );
      }
    } catch (error) {
      failures.push(error);
    }
  } else if (firstTemporaryPath !== undefined) {
    try {
      await removeTemporaryFile(firstTemporaryPath, operations);
    } catch (error) {
      failures.push(error);
    }
  }

  if (secondTemporaryPath !== undefined) {
    try {
      await removeTemporaryFile(secondTemporaryPath, operations);
    } catch (error) {
      failures.push(error);
    }
  }

  throwFailures(failures);
}

export async function writeJsonFileAtomically(
  targetPath: string,
  value: unknown,
  operations: AtomicFileOperations = nodeAtomicFileOperations,
): Promise<void> {
  const serialized: unknown = JSON.stringify(value, undefined, 2);
  if (typeof serialized !== "string") {
    throw new TypeError("The JSON file value is not serializable.");
  }
  await writeTextFileAtomically(targetPath, `${serialized}\n`, operations);
}
