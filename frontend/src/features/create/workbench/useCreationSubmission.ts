import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { createTask } from '@/api/client'
import { clearPendingCreation, loadPendingCreation, savePendingCreation, type PendingCreation } from '@/shared/lib/pending-creation'
import { useAppStore } from '@/stores/app'
import { useAuthStore } from '@/stores/auth'

interface SubmissionOptions {
  canSubmit: () => boolean
  isSaving: () => boolean
  prepare: () => Promise<PendingCreation['payload']>
  persistDraft: () => void
  accepted: (userId: string, pending: PendingCreation) => void
  directorConflict: () => void
}

export function apiErrorMessage(error: unknown, fallback: string) {
  const err = error as { response?: { data?: { message?: string; error?: string } }; message?: string }
  return err.response?.data?.message || err.response?.data?.error || err.message || fallback
}

export function creationErrorMessage(error: unknown, fallback: string) {
  const code = (error as { response?: { data?: { code?: string } } }).response?.data?.code
  if (code === 'PROMPT_REQUIRED') return '请先填写画面描述，再提交任务。'
  if (code?.startsWith('DIRECTOR_')) return '镜头板或引用内容已变化，本次未提交。请重新读取并应用镜头后核对参数，或返回导演台。'
  if (code === 'INSUFFICIENT_BALANCE') return '余额不足，无法预扣。请前往钱包查看余额或使用兑换码。'
  if (code === 'STORAGE_UNAVAILABLE') return '素材与成片存储暂不可用，请稍后重试。本次未提交任务。'
  if (code === 'SUPPLY_UNAVAILABLE' || code === 'UNAVAILABLE_COMBINATION') return '当前模型或参数组合暂不可用，请调整参数或稍后重试。'
  return fallback
}

export function useCreationSubmission(options: SubmissionOptions) {
  const router = useRouter()
  const app = useAppStore()
  const auth = useAuthStore()
  const loading = ref(false)
  const pendingCreation = ref<PendingCreation | null>(null)
  const submissionError = ref('')
  const recoveryError = ref('')

  async function submit() {
    if (!options.canSubmit() || loading.value) return
    const userId = auth.user?.id
    if (!userId) return
    loading.value = true
    submissionError.value = ''
    try {
      restorePendingCreation()
      if (pendingCreation.value || recoveryError.value) return
      const payload = await options.prepare()
      if (auth.user?.id !== userId) return
      // Another tab may have submitted while these materials were uploading.
      restorePendingCreation()
      if (pendingCreation.value || recoveryError.value) return
      const pending: PendingCreation = {
        requestId: `create_${Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join('_')}`,
        payload,
      }
      options.persistDraft()
      try { savePendingCreation(userId, pending) }
      catch { throw new Error('浏览器无法保存提交记录，暂未提交任务。请允许本地存储后重试。') }
      pendingCreation.value = pending
      await sendPendingCreation(userId, pending)
    }
    catch (error) {
      submissionError.value = apiErrorMessage(error, '素材准备失败，暂未提交任务，请重试。')
    }
    finally { loading.value = false }
  }

  function restorePendingCreation() {
    recoveryError.value = ''
    try { pendingCreation.value = auth.user?.id ? loadPendingCreation(auth.user.id) : null }
    catch { recoveryError.value = '无法读取上次提交记录，请先在任务中核对结果，或联系支持。' }
  }

  async function recoverSubmission() {
    if (loading.value || options.isSaving() || !auth.user?.id || !pendingCreation.value) return
    const userId = auth.user.id
    loading.value = true
    submissionError.value = ''
    try { await sendPendingCreation(userId, pendingCreation.value) }
    finally { loading.value = false }
  }

  async function sendPendingCreation(userId: string, pending: PendingCreation) {
    let accepted = false
    const balanceMutation = auth.beginBalanceMutation()
    try {
      const result = await createTask(pending.payload, pending.requestId)
      if (!result.task?.id || !result.order?.id || !Number.isFinite(result.order.amount) || !Number.isFinite(result.wallet?.balance)) {
        throw new Error('提交响应不完整')
      }
      accepted = true
      if (auth.user?.id !== userId) return
      auth.acceptBalanceMutation(balanceMutation, result.wallet.balance)
      app.notify(`任务已提交，消费 ¥${result.order.amount.toFixed(2)}`)
      options.accepted(userId, pending)
      await router.push({ path: `/app/works/${result.task.id}`, query: pending.payload.directorContext ? { directorProject: pending.payload.directorContext.projectId, directorShot: pending.payload.directorContext.shotId } : undefined })
      clearPendingCreation(userId, pending.requestId)
      pendingCreation.value = null
    }
    catch (error) {
      if (auth.user?.id !== userId) return
      const response = (error as { response?: { status?: number; data?: { code?: string } } }).response
      const code = response?.data?.code
      // Only explicit application rejections prove no task was committed. A
      // timeout, proxy error or unknown response keeps the original request.
      const directorNotFound = !!pending.payload.directorContext && response?.status === 404 && code === 'NOT_FOUND'
      const rejected = !accepted && ((code && ['BAD_REQUEST', 'PROMPT_REQUIRED', 'UNAVAILABLE_COMBINATION', 'INSUFFICIENT_BALANCE', 'SUPPLY_UNAVAILABLE', 'STORAGE_UNAVAILABLE', 'DIRECTOR_BOARD_CONFLICT', 'DIRECTOR_SHOT_MISSING', 'DIRECTOR_BOARD_INVALID', 'DIRECTOR_REFERENCE_INVALID', 'DIRECTOR_TASK_INVALID', 'DIRECTOR_SELECTION_NOT_READY'].includes(code)) || directorNotFound)
      if (rejected) {
        clearPendingCreation(userId, pending.requestId)
        pendingCreation.value = null
        submissionError.value = creationErrorMessage(error, '当前参数无法提交，请检查素材和生成设置后重试。')
        if (code === 'DIRECTOR_BOARD_CONFLICT' || code === 'DIRECTOR_SHOT_MISSING' || directorNotFound) {
          if (directorNotFound) submissionError.value = '作品或镜头已不可用，本次未提交。镜头草稿仍保留，请返回资产核对作品。'
          options.directorConflict()
        }
      } else {
        submissionError.value = '尚未确认提交结果，请核对原提交，不要另建相同任务。重试将使用原请求编号。'
      }
    }
    finally { auth.finishBalanceMutation(balanceMutation) }
  }

  return { loading, pendingCreation, submissionError, recoveryError, submit, restorePendingCreation, recoverSubmission }
}
