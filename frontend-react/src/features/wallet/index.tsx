import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Gift,
  History,
  Loader2,
  RefreshCw,
  Wallet,
} from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { EmptyState, PageError, PageHeader } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import './wallet.css'
import { Skeleton } from '@/components/ui/skeleton'
import { ClientInvitations } from '@/features/invitations'

type WalletInfo = { balance: number }
type Transaction = {
  id: string
  type: string
  amount: number
  desc: string
  time: string
}
type Transactions = {
  items: Transaction[]
  total: number
  page: number
  pageSize: number
}

const PAGE_SIZE = 10
const money = (value: number) =>
  new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(
    value,
  )

export function WalletPage() {
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [code, setCode] = useState('')
  const wallet = useQuery({
    queryKey: ['wallet'],
    queryFn: () => api.get<WalletInfo>('/client/wallet'),
  })
  const transactions = useQuery({
    queryKey: ['wallet-transactions', page],
    queryFn: () =>
      api.get<Transactions>('/client/wallet/transactions', {
        page,
        pageSize: PAGE_SIZE,
      }),
  })
  const redeem = useMutation({
    mutationFn: () =>
      api.post<{ credited: number; ledgerId: string; alreadyRedeemed: boolean; wallet: WalletInfo }>(
        '/client/wallet/redeem',
        { code: code.trim() },
      ),
    onSuccess: async (result) => {
      queryClient.setQueryData<WalletInfo>(['wallet'], result.wallet)
      setCode('')
      setPage(1)
      if (result.alreadyRedeemed) toast.info('已领取过，本次未重复入账')
      else toast.success(`已兑换 ${money(result.credited)}`)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['wallet'] }),
        queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] }),
      ])
    },
  })

  function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (code.trim() && !redeem.isPending) redeem.mutate()
  }

  const pages = Math.max(
    1,
    Math.ceil((transactions.data?.total ?? 0) / PAGE_SIZE),
  )

  return <div className="wallet-page">
    <PageHeader title="钱包" actions={<><ClientInvitations /><Button variant="ghost" onClick={() => { void wallet.refetch(); void transactions.refetch() }} disabled={wallet.isFetching || transactions.isFetching}><RefreshCw className={wallet.isFetching || transactions.isFetching ? 'animate-spin' : ''} />刷新</Button></>} />
    <section className="wallet-overview">
      <div className="wallet-balance"><span className="wallet-section-label"><Wallet className="size-4" />可用余额</span>{wallet.isPending ? <Skeleton className="h-12 w-44" /> : wallet.isError ? <PageError error={wallet.error} retry={() => { void wallet.refetch() }} /> : <p className="wallet-amount" aria-label="可用余额">{money(wallet.data.balance)}</p>}<Link className="wallet-create-link" to="/app/create">继续创作<ArrowUpRight className="size-4" /></Link><p className="wallet-balance-note">确认生成后预扣，失败或取消成功后退款。</p></div>
      <div className="wallet-redeem"><h2 className="wallet-section-label"><Gift className="size-4" />兑换余额</h2><form onSubmit={submitCode} className="wallet-redeem-form space-y-3"><Label htmlFor="redeem-code">兑换码</Label><div className="wallet-redeem-controls"><Input id="redeem-code" placeholder="输入兑换码" autoComplete="off" value={code} onChange={event => { setCode(event.target.value); redeem.reset() }} disabled={redeem.isPending} /><Button type="submit" disabled={!code.trim() || redeem.isPending}>{redeem.isPending && <Loader2 className="animate-spin" />}确认兑换</Button></div>{redeem.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(redeem.error, '兑换失败，请检查兑换码')}</p>}</form></div>
    </section>
    <section className="wallet-ledger" aria-label="收支明细"><div className="wallet-ledger-heading"><h2>收支明细</h2></div>
      {transactions.isPending ? <div className="space-y-4" role="status" aria-label="正在读取收支明细">{[1,2,3].map(item => <Skeleton key={item} className="h-14 w-full" />)}</div> : transactions.isError ? <PageError error={transactions.error} retry={() => { void transactions.refetch() }} /> : !transactions.data.items?.length ? <EmptyState variant="plain" icon={History} title="还没有收支记录" /> : <>
        <div className="wallet-transactions">{transactions.data.items.map(item => <div className="wallet-transaction" key={item.id}><span className="wallet-transaction-icon">{item.amount >= 0 ? <ArrowDownLeft /> : <ArrowUpRight />}</span><div className="wallet-transaction-description"><p>{item.type}</p><span title={item.desc}>{item.desc}</span></div><div className="wallet-transaction-value"><p data-direction={item.amount >= 0 ? 'in' : 'out'}>{item.amount > 0 ? '+' : ''}{money(item.amount)}</p><span>{item.time}</span></div></div>)}</div>
        <div className="wallet-pagination"><p>共 {transactions.data.total} 条记录 · 第 {page} / {pages} 页</p><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1 || transactions.isFetching} onClick={() => setPage(value => value - 1)}>上一页</Button><Button variant="outline" size="sm" disabled={page >= pages || transactions.isFetching} onClick={() => setPage(value => value + 1)}>下一页</Button></div></div>
      </>}
    </section>
  </div>
}
export default WalletPage
