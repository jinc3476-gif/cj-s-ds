import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import {
  isTranslationKey,
  useTranslate,
  type TranslationParams,
} from '../../i18n/index.js'
import {
  ACCEPT,
  cancelUpload,
  formatSize,
  getExtension,
  isImage,
  resolveMimeType,
  uploadAttachment,
  useUploads,
  validateFiles,
} from '../../services/attachments.js'
import { loadFile, type StoredFile } from '../../services/chat/db.js'
import { newChatIn, removeProject, saveProject, useChatStore } from '../../services/chat/store.js'
import {
  PROJECT_MAX_FILES,
  PROJECT_MAX_NAME_LENGTH,
  PROJECT_MAX_TEXT_LENGTH,
  type FileAttachment,
  type Project,
  type ProjectInstructionMode,
  type SessionSummary,
} from '../../services/chat/types.js'
import { triggerHaptic } from '../../services/haptics.js'
import { useSettings } from '../../services/settings.js'
import { createId } from '../../utils/id.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconCloseFill14,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconPaperclipOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { Menu, type MenuOption } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { FileIcon } from '../files/FileIcon.js'
import { openMediaViewer } from '../files/MediaViewer.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { SessionItem } from './SessionItem.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './Projects.module.css'

type ProjectWorkspaceI18nKey =
  | 'projectInstructions'
  | 'projectInstructionsPlaceholder'
  | 'projectInstructionMode'
  | 'projectInstructionAppend'
  | 'projectInstructionOverride'
  | 'projectKnowledgeFiles'
  | 'projectKnowledgeAdd'
  | 'projectKnowledgeEmpty'
  | 'projectKnowledgeHint'
  | 'projectKnowledgeCount'

const FALLBACK_ZH: Record<ProjectWorkspaceI18nKey, string> = {
  projectInstructions: '项目专属指令',
  projectInstructionsPlaceholder: '设定角色、回答规范或约束规则，仅对本项目下所有对话生效…',
  projectInstructionMode: '指令生效方式',
  projectInstructionAppend: '叠加全局指令',
  projectInstructionOverride: '覆盖全局指令',
  projectKnowledgeFiles: '项目知识库',
  projectKnowledgeAdd: '添加资料',
  projectKnowledgeEmpty: '暂未添加知识库资料，支持 PDF、Word、PPT、代码、文本与图片',
  projectKnowledgeHint: '最多 20 份文件，将稳定挂载在项目对话上下文前部以最大化缓存命中',
  projectKnowledgeCount: '{count} 个文件',
}

const FALLBACK_EN: Record<ProjectWorkspaceI18nKey, string> = {
  projectInstructions: 'Project instructions',
  projectInstructionsPlaceholder:
    'Define role, tone, formatting rules, or constraints for all chats in this project…',
  projectInstructionMode: 'Instruction mode',
  projectInstructionAppend: 'Append to global',
  projectInstructionOverride: 'Override global',
  projectKnowledgeFiles: 'Project knowledge',
  projectKnowledgeAdd: 'Add files',
  projectKnowledgeEmpty: 'No knowledge files yet. Supports PDF, Word, PPT, code, text, and images.',
  projectKnowledgeHint:
    'Up to 20 files, stably pinned to the start of project chats for optimal cache reuse.',
  projectKnowledgeCount: '{count} files',
}

const formatTemplate = (template: string, params?: TranslationParams): string =>
  template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : placeholder
  })

const useProjectTranslate = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return useCallback(
    (key: ProjectWorkspaceI18nKey, params?: TranslationParams): string => {
      const rawKey: string = key
      if (isTranslationKey(rawKey)) {
        return t(rawKey, params)
      }
      const table = locale === 'en-US' ? FALLBACK_EN : FALLBACK_ZH
      return formatTemplate(table[key], params)
    },
    [t, locale]
  )
}

const PlusIcon = () => (
  <svg
    width={12}
    height={12}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
  >
    <path d="M8 3.25v9.5M3.25 8h9.5" />
  </svg>
)

const MenuPlusIcon = () => (
  <svg
    width={15}
    height={15}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
  >
    <path d="M8 3.25v9.5M3.25 8h9.5" />
  </svg>
)

const FolderClosedIcon = () => (
  <svg
    width={16}
    height={16}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
  </svg>
)

const FolderOpenIcon = () => (
  <svg
    width={16}
    height={16}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />
  </svg>
)

const ChevronRightSmallIcon = () => (
  <svg
    width={12}
    height={12}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m6 3.5 4.5 4.5L6 12.5" />
  </svg>
)

const KnowledgeMiniIcon = () => (
  <svg
    width={10}
    height={10}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </svg>
)

const ProjectWorkspaceModal = ({
  initial,
  onClose,
  onSaved,
}: {
  initial: Partial<Project>
  onClose: () => void
  onSaved: (created: boolean) => void
}) => {
  const t = useTranslate()
  const pt = useProjectTranslate()
  const isMobile = useIsMobile()
  const uploadTasks = useUploads((state) => state.tasks)

  const [name, setName] = useState(initial.name ?? '')
  const [instructions, setInstructions] = useState(initial.instructions ?? '')
  const [instructionMode, setInstructionMode] = useState<ProjectInstructionMode>(
    initial.instructionMode === 'override' ? 'override' : 'append'
  )
  const [memory, setMemory] = useState(initial.memory ?? '')
  const [files, setFiles] = useState<FileAttachment[]>(() =>
    initial.files ? initial.files.map((file) => ({ ...file })) : []
  )
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const pendingBlobsRef = useRef<Map<string, Blob>>(new Map())
  const savedRef = useRef(false)

  useEffect(() => {
    const pendingBlobs = pendingBlobsRef.current
    return () => {
      if (!savedRef.current) {
        for (const id of pendingBlobs.keys()) {
          cancelUpload(id)
        }
      }
      pendingBlobs.clear()
    }
  }, [])

  const hasUploading = files.some((file) => uploadTasks[file.id]?.status === 'uploading')

  const startUpload = useCallback((apiKey: string, file: FileAttachment, blob: Blob) => {
    void uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
      .then((serverId) => {
        setFiles((previous) =>
          previous.map((item) => (item.id === file.id ? { ...item, serverId } : item))
        )
      })
      .catch(() => {})
  }, [])

  const handleAddFiles = useCallback(
    (selected: File[]) => {
      if (selected.length === 0 || busy) {
        return
      }
      setFileError(null)
      const validationError = validateFiles(selected, 0)
      if (validationError) {
        setFileError(t(validationError.key, validationError.params))
        showToast(validationError)
        return
      }
      if (files.length + selected.length > PROJECT_MAX_FILES) {
        const capError = {
          key: 'uploadMaxFiles' as const,
          params: { count: PROJECT_MAX_FILES },
        }
        setFileError(t(capError.key, capError.params))
        showToast(capError)
        return
      }
      if (!ensureApiKey()) {
        return
      }
      const apiKey = useSettings.getState().apiKey ?? ''
      const added: { attachment: FileAttachment; blob: File }[] = selected.map((file) => {
        const mimeType = resolveMimeType(file)
        return {
          blob: file,
          attachment: {
            id: createId(),
            serverId: null,
            name: file.name,
            size: file.size,
            isImage: isImage(mimeType),
            mimeType,
          },
        }
      })
      for (const { attachment, blob } of added) {
        pendingBlobsRef.current.set(attachment.id, blob)
      }
      setFiles((previous) => [...previous, ...added.map((entry) => entry.attachment)])
      for (const { attachment, blob } of added) {
        startUpload(apiKey, attachment, blob)
      }
    },
    [busy, files.length, startUpload, t]
  )

  const handleRetryFile = useCallback(
    async (file: FileAttachment) => {
      if (busy || !ensureApiKey()) {
        return
      }
      const apiKey = useSettings.getState().apiKey ?? ''
      const blob = pendingBlobsRef.current.get(file.id) ?? (await loadFile(file.id))
      if (!blob) {
        showToast({ key: 'mediaViewerFileMissing', type: 'error' })
        return
      }
      setFileError(null)
      startUpload(apiKey, file, blob)
    },
    [busy, startUpload]
  )

  const handleRemoveFile = useCallback((fileId: string) => {
    triggerHaptic('light')
    if (pendingBlobsRef.current.has(fileId)) {
      cancelUpload(fileId)
      pendingBlobsRef.current.delete(fileId)
    }
    setFiles((previous) => previous.filter((item) => item.id !== fileId))
    setFileError(null)
  }, [])

  const handlePreviewFile = useCallback(
    (file: FileAttachment) => {
      const tasks = useUploads.getState().tasks
      const resolvedFiles = files.map((item) => {
        const task = tasks[item.id]
        return task?.status === 'done' ? { ...item, serverId: task.serverId } : item
      })
      const target = resolvedFiles.find((item) => item.id === file.id) ?? file
      const blobOverride = pendingBlobsRef.current.get(file.id)
      const blobMap =
        pendingBlobsRef.current.size > 0
          ? Object.fromEntries(pendingBlobsRef.current.entries())
          : undefined
      openMediaViewer({
        file: target,
        siblings: resolvedFiles,
        ...(blobOverride ? { blobOverride } : {}),
        ...(blobMap ? { blobMap } : {}),
      })
    },
    [files]
  )

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    event.nativeEvent.stopPropagation()
    setDragging(false)
    const dropped = Array.from(event.dataTransfer.files)
    if (dropped.length > 0) {
      handleAddFiles(dropped)
    }
  }

  const submit = async () => {
    if (!name.trim() || busy || hasUploading) {
      return
    }
    setBusy(true)
    setSaveError(false)
    try {
      const tasks = useUploads.getState().tasks
      const finalFiles: FileAttachment[] = files.map((file) => {
        const task = tasks[file.id]
        return task?.status === 'done' ? { ...file, serverId: task.serverId } : file
      })
      const retainedIds = new Set(finalFiles.map((file) => file.id))
      const newFiles: StoredFile[] = []
      for (const [id, blob] of pendingBlobsRef.current.entries()) {
        if (retainedIds.has(id)) {
          newFiles.push({ id, blob })
        }
      }
      const ok = await saveProject(initial.id, {
        name,
        memory,
        instructions,
        instructionMode,
        files: finalFiles,
        newFiles,
      })
      if (!ok) {
        throw new Error('saveProject returned false')
      }
      savedRef.current = true
      pendingBlobsRef.current.clear()
      onSaved(!initial.id)
    } catch {
      setSaveError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={t(initial.id ? 'editProject' : 'createProject')}
      closable
      className={styles.workspaceModal}
      mainClassName={styles.workspaceModalMain}
      onClose={() => {
        if (!busy) {
          onClose()
        }
      }}
      footer={
        <>
          <Button variant="outlined" disabled={busy} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            disabled={!name.trim() || busy || hasUploading}
            onClick={() => void submit()}
          >
            {t('confirm')}
          </Button>
        </>
      }
    >
      <div className={styles.workspaceFields}>
        <div className={styles.fieldGroup}>
          <div className={styles.fieldHeader}>
            <label className={styles.fieldLabel} htmlFor="quovia-project-name">
              {t('projectName')}
            </label>
            <span className={styles.charCount}>
              {name.length} / {PROJECT_MAX_NAME_LENGTH}
            </span>
          </div>
          <input
            id="quovia-project-name"
            className={styles.textInput}
            autoFocus={!isMobile || !initial.id}
            maxLength={PROJECT_MAX_NAME_LENGTH}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>

        <div className={styles.fieldGroup}>
          <div className={styles.fieldHeader}>
            <label className={styles.fieldLabel} htmlFor="quovia-project-instructions">
              {pt('projectInstructions')}
            </label>
            <span className={styles.charCount}>
              {instructions.length} / {PROJECT_MAX_TEXT_LENGTH}
            </span>
          </div>
          <div className={styles.modeRow}>
            <span className={styles.modeLabel}>{pt('projectInstructionMode')}</span>
            <div
              className={styles.modePills}
              role="radiogroup"
              aria-label={pt('projectInstructionMode')}
            >
              <button
                type="button"
                role="radio"
                aria-checked={instructionMode === 'append'}
                className={clsx(
                  styles.modePill,
                  instructionMode === 'append' && styles.modePillActive
                )}
                onClick={() => setInstructionMode('append')}
              >
                {pt('projectInstructionAppend')}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={instructionMode === 'override'}
                className={clsx(
                  styles.modePill,
                  instructionMode === 'override' && styles.modePillActive
                )}
                onClick={() => setInstructionMode('override')}
              >
                {pt('projectInstructionOverride')}
              </button>
            </div>
          </div>
          <textarea
            id="quovia-project-instructions"
            className={styles.textarea}
            rows={4}
            maxLength={PROJECT_MAX_TEXT_LENGTH}
            placeholder={pt('projectInstructionsPlaceholder')}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </div>

        <div className={styles.fieldGroup}>
          <div className={styles.fieldHeader}>
            <label className={styles.fieldLabel} htmlFor="quovia-project-memory">
              {t('projectMemory')}
            </label>
            <span className={styles.charCount}>
              {memory.length} / {PROJECT_MAX_TEXT_LENGTH}
            </span>
          </div>
          <textarea
            id="quovia-project-memory"
            className={styles.textarea}
            rows={3}
            maxLength={PROJECT_MAX_TEXT_LENGTH}
            value={memory}
            onChange={(event) => setMemory(event.target.value)}
          />
        </div>

        <div
          className={clsx(styles.knowledgeSection, dragging && styles.knowledgeDragging)}
          onDragEnter={(event) => {
            event.preventDefault()
            event.stopPropagation()
            event.nativeEvent.stopPropagation()
            if (!dragging) {
              setDragging(true)
            }
          }}
          onDragOver={(event) => {
            event.preventDefault()
            event.stopPropagation()
            event.nativeEvent.stopPropagation()
            if (!dragging) {
              setDragging(true)
            }
          }}
          onDragLeave={(event) => {
            event.stopPropagation()
            event.nativeEvent.stopPropagation()
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setDragging(false)
            }
          }}
          onDrop={handleDrop}
        >
          <div className={styles.knowledgeHeader}>
            <div className={styles.knowledgeTitleRow}>
              <span className={styles.fieldLabel}>{pt('projectKnowledgeFiles')}</span>
              <span className={styles.knowledgeQuota}>
                {files.length} / {PROJECT_MAX_FILES}
              </span>
            </div>
            <button
              type="button"
              className={styles.addFileBtn}
              disabled={busy || files.length >= PROJECT_MAX_FILES}
              onClick={() => fileInputRef.current?.click()}
            >
              <IconPaperclipOutline16 />
              <span>{pt('projectKnowledgeAdd')}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPT}
              className={styles.hiddenInput}
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? [])
                event.target.value = ''
                handleAddFiles(picked)
              }}
            />
          </div>
          <div className={styles.knowledgeHint}>{pt('projectKnowledgeHint')}</div>
          {fileError ? (
            <div className={styles.inlineError} role="alert">
              {fileError}
            </div>
          ) : null}
          {files.length === 0 ? (
            <div className={styles.knowledgeEmpty}>{pt('projectKnowledgeEmpty')}</div>
          ) : (
            <div className={styles.knowledgeList}>
              {files.map((file) => {
                const task = uploadTasks[file.id]
                const status = task?.status ?? 'done'
                const ext = getExtension(file.name)
                const errorText =
                  task?.status === 'error' ? t(task.error.key, task.error.params) : undefined
                const canRetry = task?.status === 'error' && task.retryable
                const subtitle =
                  status === 'uploading'
                    ? t('uploadFileStatusUploading')
                    : status === 'error'
                      ? (errorText ?? t('uploadFileStatusFailed'))
                      : [ext, formatSize(file.size)].filter(Boolean).join(' · ')
                return (
                  <div
                    key={file.id}
                    className={clsx(
                      styles.knowledgeItem,
                      status === 'error' && styles.knowledgeItemError
                    )}
                    role="button"
                    tabIndex={0}
                    title={file.name}
                    onClick={() => handlePreviewFile(file)}
                    onKeyDown={(event) => {
                      if (
                        event.target === event.currentTarget &&
                        (event.key === 'Enter' || event.key === ' ')
                      ) {
                        event.preventDefault()
                        handlePreviewFile(file)
                      }
                    }}
                  >
                    <div className={styles.knowledgeIcon} aria-hidden="true">
                      {status === 'uploading' ? (
                        <span className={styles.uploadSpinner} />
                      ) : (
                        <FileIcon ext={ext} />
                      )}
                    </div>
                    <div className={styles.knowledgeMeta}>
                      <div className={styles.knowledgeName}>{file.name}</div>
                      <div
                        className={clsx(
                          styles.knowledgeSub,
                          status === 'error' && styles.knowledgeSubError
                        )}
                      >
                        {subtitle}
                      </div>
                    </div>
                    <div className={styles.knowledgeItemActions}>
                      {canRetry ? (
                        <button
                          type="button"
                          className={styles.knowledgeActionBtn}
                          aria-label={t('retry')}
                          title={t('uploadRetry', {
                            message: errorText ?? t('uploadFileStatusFailed'),
                          })}
                          onClick={(event) => {
                            event.stopPropagation()
                            void handleRetryFile(file)
                          }}
                        >
                          <IconRefreshOutline16 />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={clsx(styles.knowledgeActionBtn, styles.knowledgeRemoveBtn)}
                        aria-label={t('delete')}
                        onClick={(event) => {
                          event.stopPropagation()
                          handleRemoveFile(file.id)
                        }}
                      >
                        <IconCloseFill14 />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {saveError ? (
          <div className={styles.inlineError} role="alert">
            {t('projectSaveError')}
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

export const Projects = ({
  onDelete,
  onMoveProject,
}: {
  onDelete: (session: SessionSummary) => void
  onMoveProject?: (session: SessionSummary) => void
}) => {
  const t = useTranslate()
  const pt = useProjectTranslate()
  const { projects, sessions, activeId, activeProjectId, ready, importingHistory } = useChatStore(
    (s) => ({
      projects: s.projects,
      sessions: s.sessions,
      activeId: s.activeId,
      activeProjectId: s.activeProjectId,
      ready: s.ready,
      importingHistory: s.importingHistory,
    })
  )
  const [editing, setEditing] = useState<Partial<Project> | null>(null)
  const [deleting, setDeleting] = useState<Project | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState(false)

  return (
    <section
      className={clsx(styles.projects, projects.length > 0 && styles.hasProjects)}
      aria-label={t('projects')}
    >
      <div className={styles.header}>
        <span className={styles.heading}>{t('projects')}</span>
        <button
          type="button"
          className={styles.create}
          aria-label={t('createProject')}
          title={t('createProject')}
          disabled={!ready || importingHistory}
          onClick={() => setEditing({})}
        >
          <PlusIcon />
          <span>{t('createProjectShort')}</span>
        </button>
      </div>
      {projects.length > 0 ? (
        <div className={styles.projectList}>
          {projects.map((p) => {
            const projectSessions = sessions.filter((s) => s.projectId === p.id)
            const isActiveProject = p.id === activeProjectId
            const knowledgeCount = p.files?.length ?? 0
            const projectOptions: MenuOption[] = [
              {
                key: 'new-chat',
                label: t('newProjectChat'),
                icon: <MenuPlusIcon />,
                onSelect: () => {
                  newChatIn(p.id)
                  closeMobileSider()
                },
              },
              {
                key: 'edit',
                label: t('editProject'),
                icon: <IconEditOutline16 />,
                onSelect: () => setEditing(p),
              },
              {
                key: 'delete',
                label: t('deleteProject'),
                icon: <IconTrashOutline16 />,
                danger: true,
                onSelect: () => {
                  setDeleteError(false)
                  setDeleting(p)
                },
              },
            ]
            return (
              <details
                key={p.id}
                className={clsx(styles.project, isActiveProject && styles.projectActive)}
                open={isActiveProject}
              >
                <summary className={styles.summary}>
                  <span className={styles.folderIcon} aria-hidden="true">
                    <span className={styles.folderClosed}>
                      <FolderClosedIcon />
                    </span>
                    <span className={styles.folderOpen}>
                      <FolderOpenIcon />
                    </span>
                  </span>
                  <span className={styles.titleGroup}>
                    <span className={styles.projectName} title={p.name}>
                      {p.name}
                    </span>
                    {knowledgeCount > 0 ? (
                      <span
                        className={styles.knowledgeBadge}
                        title={pt('projectKnowledgeCount', { count: knowledgeCount })}
                        aria-label={pt('projectKnowledgeCount', { count: knowledgeCount })}
                      >
                        <KnowledgeMiniIcon />
                        <span>{knowledgeCount}</span>
                      </span>
                    ) : null}
                    <span className={styles.chevron} aria-hidden="true">
                      <ChevronRightSmallIcon />
                    </span>
                  </span>
                  <div className={styles.actions}>
                    {projectSessions.length > 0 ? (
                      <span className={styles.count} aria-hidden="true">
                        {projectSessions.length}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className={styles.newChatBtn}
                      aria-label={t('newProjectChat')}
                      title={t('newProjectChat')}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        newChatIn(p.id)
                        closeMobileSider()
                      }}
                    >
                      <PlusIcon />
                      <span>{t('newProjectChatShort')}</span>
                    </button>
                    <div
                      className={styles.menuWrap}
                      onClick={(event) => {
                        event.stopPropagation()
                      }}
                    >
                      <Menu options={projectOptions}>
                        {({ toggle }) => (
                          <IconButton
                            icon={<IconEllipsisOutline16 />}
                            aria-label={t('projectActions')}
                            onClick={(event) => {
                              event.preventDefault()
                              event.stopPropagation()
                              toggle()
                            }}
                          />
                        )}
                      </Menu>
                    </div>
                  </div>
                </summary>
                <div className={styles.children}>
                  {projectSessions.length > 0 ? (
                    projectSessions.map((s) => (
                      <SessionItem
                        key={s.id}
                        session={s}
                        active={activeId === s.id}
                        nested
                        onDelete={() => onDelete(s)}
                        onMoveProject={onMoveProject}
                      />
                    ))
                  ) : (
                    <div className={styles.empty}>{t('projectEmptyChats')}</div>
                  )}
                </div>
              </details>
            )
          })}
        </div>
      ) : null}
      {deleting ? (
        <Modal
          title={t('deleteProjectTitle')}
          onClose={() => {
            if (!deleteBusy) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deleteBusy} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deleteBusy}
                onClick={async () => {
                  setDeleteBusy(true)
                  setDeleteError(false)
                  try {
                    if (await removeProject(deleting.id)) {
                      setDeleting(null)
                    } else {
                      setDeleteError(true)
                    }
                  } finally {
                    setDeleteBusy(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteProjectDescription', {
            name: deleting.name,
            count: sessions.filter((session) => session.projectId === deleting.id).length,
          })}
          {deleteError ? (
            <div className={styles.inlineError} role="alert">
              {t('projectDeleteError')}
            </div>
          ) : null}
        </Modal>
      ) : null}
      {editing ? (
        <ProjectWorkspaceModal
          key={editing.id ?? 'new'}
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={(created) => {
            setEditing(null)
            if (created) {
              closeMobileSider()
            }
          }}
        />
      ) : null}
    </section>
  )
}
