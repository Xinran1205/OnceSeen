import { useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import {
  ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, CalendarDays, Check, ChevronDown, CircleAlert, CircleCheck,
  FileSearch, Globe2, History, KeyRound, Laptop, LoaderCircle, LockKeyhole,
  Pause, Play, Plus, RotateCw, Search, Settings2, ShieldCheck, Trash2, X,
} from "lucide-react"
import { connect, type Card, type Command, type Excerpt, type State } from "./client"
import "./ui.css"

type Site = State["sites"][number]
type Answer = NonNullable<State["result"]>
type Period = Extract<Command, { type: "search" }>["period"]
type Confirmation = {
  title: string
  detail: string
  command: Command
}
type Confirm = (action: Confirmation) => void

function Brand() {
  return <div className="brand">
    <svg width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <rect width="36" height="36" rx="11" fill="currentColor" />
      <path d="M7 12.5c5.5-.4 9 1.6 11 4.4 2-2.8 5.5-4.8 11-4.4v12c-5.5-.4-9 1.2-11 3.2-2-2-5.5-3.6-11-3.2z" fill="#fffef6" />
      <path d="M18 17v10" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="18" cy="9.5" r="3.4" fill="#ffbe61" />
    </svg>
    OnceSeen
  </div>
}

function Illustration() {
  return <svg className="illustration" viewBox="0 0 350 142" fill="none" aria-hidden="true">
    <ellipse cx="183" cy="130" rx="118" ry="6" fill="#b4dcd0" opacity=".42" />
    <circle cx="214" cy="58" r="50" fill="#ffd483" />
    <g stroke="#196458" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 107c92-57 43-104 11-58-26 37 51 54 95-15M265 57c51-35 94 20 48 36s-36-26 23-31" stroke="#7cb6a8" strokeDasharray="4 6" />
      <path d="M111 81 61 99l109 30 124-24-84-32z" fill="#277a6a" />
      <path d="M77 81v16l93 26 108-21V86l-98 17z" fill="#bee6d8" />
      <path d="M77 93c35 4 73 12 93 30 24-16 70-26 108-26M77 87l93 24 107-19" stroke="#5f9c90" />
      <path d="M170 120Q151 93 70 88L57 63q70-1 113 42 31-38 118-43l-9 28q-85 4-109 30Z" fill="#f8fff9" />
      <path d="M170 120Q140 84 86 76l-9-31q65 10 93 54 36-38 96-47l-6 27q-59 9-90 41Z" fill="#dfefe6" />
      <path d="M170 120q-8-37-55-61l-3-38q49 21 58 72 18-45 68-56l-6 34q-49 11-62 49Z" fill="#fffef5" />
      <path d="M170 93v25M117 36q30 15 41 41m-41-30q23 12 30 26m75-20q-23 9-33 24m31-15q-14 6-22 16" stroke="#83ada2" />
      <path d="m234 81-13 11-4 28 11-9 6 6 6-37Z" fill="#ef815f" />
      <path d="M296 17q1 12 12 13-11 1-12 13-1-12-12-13 11-1 12-13ZM79 5q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9Z" fill="#fffdf4" />
      <path d="m149 17 6 8m7-15 4 12m14-6-3 7" stroke="#2b7c6b" />
    </g>
  </svg>
}

const day = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "numeric", day: "numeric",
})
const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
})
const timestamp = (time: number) => day.format(time) + " " + clock.format(time)

function Rebuild({ busy }: { busy?: boolean }) {
  return <button className="soft" data-testid="rebuild" disabled={busy}
    onClick={() => send({ type: "rebuild" })}><RotateCw />重建索引</button>
}

function Messages({ state }: { state: State }) {
  const { error, notice, landing, landingTarget: target } = state
  const repair = state.repair && state.paired && state.connected
  if (error || repair) return <div role="alert" className="message warning recovery">
    <CircleAlert />
    <p>{error || "本机索引无法读取，请重建索引。"}
      {repair && state.popup && "请到「完整搜索」的「记录设置」中操作。"}
    </p>
    {repair && !state.popup && <Rebuild busy={state.busy} />}
  </div>
  return <>
    {notice && !state.expired && state.connected && <p role="status" className="message"><CircleCheck />{notice}</p>}
    {state.paired && state.connected && landing && (
      <div role="status" data-testid="landing" data-status={landing} data-at={target?.at}
        className={landing === "located" ? "message" : "message warning"}>
        {landing === "located" ? <CircleCheck /> : <CircleAlert />}
        <div>
          {landing === "located" && "上次打开时，已在原页定位到当时的段落。"}
          {landing === "changed" && "上次打开时页面已变化，未定位到原段。"}
          {landing === "unknown" && "上次打开时未能核实原段，不能确认是否到达。"}
          {target && <details className="landing-detail">
            <summary>核对了 {timestamp(target.at)} 的记录{target.version && `（本次列表第 ${target.version} 版）`}
              {" · "}<bdi>{target.url.replace(/^https:\/\//, "")}</bdi></summary>
            <strong><bdi>{target.title}</bdi></strong>
            {target.quote !== target.title && <p><bdi>{target.quote}</bdi></p>}
          </details>}
        </div>
      </div>
    )}
  </>
}

function Header({ state, settings, toggle }: {
  state: State | null, settings: boolean, toggle: () => void,
}) {
  return <header><div className="wrap bar">
    <Brand />
    {state?.paired && state.connected && <>
      <span className="paired"><i />本机已配对</span>
      {state.popup
        ? <button className="link" data-testid="launch" onClick={() => send({ type: "launch" })}>
            完整搜索 <ArrowUpRight />
          </button>
        : <>
          <button className="soft" data-testid="pause" data-paused={state.paused} disabled={state.busy}
            onClick={() => send({ type: "pause", paused: !state.paused })}>
            {state.paused ? <><Play />恢复记录</> : <><Pause />暂停记录</>}
          </button>
          <button className="plain" data-testid={settings ? "recall" : "settings"}
            disabled={state.busy && !state.reading} onClick={toggle}>
            {settings ? <><ArrowLeft />返回搜索</> : <><Settings2 />记录设置</>}
          </button>
        </>}
    </>}
  </div></header>
}

function Start({ state, pair }: { state: State | null, pair: () => void }) {
  return <main className="welcome">
    <Illustration />
    {!state ? <p className="inline"><LoaderCircle className="spin" />正在连接本机…</p> : <>
      {!state.connected ? <>
        <h1>本机记录已锁定</h1>
        <Messages state={state} />
        <p>{state.screenLocked
          ? "无法确认屏幕已解锁。请先解锁 Windows，再从 Chrome 工具栏重新打开曾见。"
          : "连接中断时无法查找。请确认本机程序已安装，再从 Chrome 工具栏打开曾见。"}</p>
        <p className="fine">仍可从 Windows 开始菜单中打开曾见的维护工具，清除本机记录。</p>
      </> : !state.popup ? <>
        <h1>等待本机验证</h1>
        <p>连接通过验证后才能查找文章。若一直停在这里，请从 Chrome 工具栏重新打开曾见。</p>
        <Messages state={state} />
      </> : state.pairCode ? <>
        <h1>核对配对码</h1>
        <p>请在 Windows 弹窗中确认两边的数字一致。若不一致，请取消配对。</p>
        <strong className="pair-code" aria-live="polite">{state.pairCode}</strong>
        <Messages state={state} />
      </> : <>
        <h1>让曾见记住文章出处</h1>
        <p>先将 Chrome 与这台电脑配对。你可以逐站选择要记录的文章，随时暂停或清除。</p>
        <Messages state={state} />
        <button className="primary" disabled={state.busy} data-testid="pair"
          onClick={pair}><KeyRound />{state.busy ? "正在配对…" : "配对这台电脑"}</button>
        <p className="fine inline"><LockKeyhole />配对不会自动开始记录</p>
      </>}
    </>}
  </main>
}

const retention = "记录仅在 30 天内可查。若到期时本机服务离线，副本将在下次连接时清理。"

function Consent({ paused }: { paused: boolean }) {
  return <div className="consent">
    <p>{paused ? "记录已暂停。恢复后，" : "授权后，"}只记录在前台新打开的公开测试文章（<bdi>/articles/</bdi>）。当前页和旧历史不补录。</p>
    <p>标题、地址、时间、段落与文字图注保存在本机，需连接本机才能查找。{retention}</p>
    <p>清除浏览器历史或移除扩展不会删除副本。可在「记录设置」清除。曾见确认站点权限已撤销后，会开始清理本站副本。</p>
  </div>
}

function needsConfirmation(site: Site) {
  return !site.enabled && site.held === true
}

function Grant({ site, busy, popup }: { site: Site, busy?: boolean, popup: boolean }) {
  const held = needsConfirmation(site)
  return <button className="primary" disabled={busy}
    data-testid={"grant-" + site.host} aria-label={(held ? "继续使用旧记录 " : "允许记录 ") + site.host}
    onClick={() => send({ type: "grant", host: site.host })}>
    {held ? "继续使用旧记录" : <><Plus />{popup ? "允许记录本站" : "允许记录"}</>}
  </button>
}

function RetryCapture({ site, busy }: { site: Site, busy?: boolean }) {
  return <button className="soft" data-testid={"retry-" + site.host} disabled={busy}
    aria-label={"重试准备 " + site.host} onClick={() => send({ type: "prepare", host: site.host })}>
    <RotateCw />重试准备
  </button>
}

function SiteRow({ site, busy, confirm, paused }: {
  site: Site, busy?: boolean, confirm: Confirm, paused: boolean,
}) {
  const held = needsConfirmation(site)
  return <div className="site" data-testid={"site-" + site.host}
    data-enabled={site.enabled} data-held={held} data-capture={site.capture}
    data-count={site.enabled ? site.count : undefined}>
    <div>
      <strong><bdi>{site.host}</bdi></strong>
      {held ? <>
        <span className="conflict">需确认</span>
        <p className="fine">无法确认断开期间的站点权限是否一直有效。本站记录已锁定，你可以继续使用未过期的记录，或清除本站副本。</p>
      </> : <div className="fine" role="status">{site.removing ? "正在清理记录并移除站点权限…" :
        !site.enabled ? "未授权" :
        site.capture === "preparing" ? "准备中，请稍候" :
        site.capture === "failed" ? "已授权，暂时无法记录新文章" :
        paused ? "已暂停" : site.count && site.since != null ? day.format(site.since) + " 起" : "已就绪"}
        {site.enabled && site.count != null && " · " + site.count + " 条"}</div>}
      {site.capture === "failed" && <p>已有记录仍可查。重试成功后请重新打开文章。</p>}
    </div>
    {!site.enabled && !site.removing && <Grant site={site} busy={busy} popup={false} />}
    {site.capture === "failed" && <RetryCapture site={site} busy={busy} />}
    {(site.enabled || held) && <button className={held ? "danger" : "plain"} disabled={busy}
      data-testid={"revoke-" + site.host} aria-label={"忘记 " + site.host}
      onClick={() => confirm({
        title: "忘记 " + site.host + "？",
        detail: "将停止记录并清除本站的本机副本。再次授权只会记录之后打开的文章。",
        command: { type: "revoke", host: site.host },
      })}>忘记本站</button>}
  </div>
}

function Sources({ state, confirm }: { state: State, confirm: Confirm }) {
  const { sites, busy } = state
  const enabled = sites.filter(site => site.enabled)
  return <section className="panel sources" aria-label="记录站点">
    <h2><Globe2 />记录站点</h2>
    <p className="fine">{enabled.length} / {sites.length} 个合成测试站点已授权</p>
    {enabled.length < sites.length && <Consent paused={state.paused} />}
    {sites.map(site => <SiteRow key={site.host} site={site} paused={state.paused} busy={busy} confirm={confirm} />)}
    {enabled.length === sites.length && <p className="fine footnote">
      {retention}暂停或断开连接期间的文章不会补录。
    </p>}
  </section>
}

const periods: [Period, string][] = [
  ["auto", "按线索"], ["today", "今天"], ["week", "只看上周"], ["all", "不限时间"],
]

function Passage({ index, text }: { index: number, text: string }) {
  return <bdi data-testid="paragraph" data-index={index}>{text}</bdi>
}

function Context({ card, parts }: { card: Excerpt, parts: NonNullable<Excerpt["context"]> }) {
  const primary = parts.find(part => part.hit && part.text === card.quote)
  const main = useRef<HTMLQuoteElement>(null)
  useEffect(() => {
    // A long preceding paragraph can push the actual hit below the viewport.
    main.current?.scrollIntoView({ block: "nearest" })
  }, [])
  return <div className="passages" data-testid="context-panel">
    {parts.map((part, i) => {
      const omitted = i > 0 ? part.index - parts[i - 1].index - 1 : 0
      return <div key={part.index}>
        {omitted > 0 && <p className="fine omission">中间省略 {omitted} 段</p>}
        <div className={part.hit ? "passage hit" : "passage"}>
          <span className="fine">第 {part.index + 1} 段{part === primary ? " · 命中原段" : part.hit ? " · 同版引文" : ""}</span>
          {part === primary
            ? <blockquote ref={main} data-testid="quote"><Passage {...part} /></blockquote>
            : <p><Passage {...part} /></p>}
        </div>
      </div>
    })}
  </div>
}

function HistoryPanel({ card, records }: { card: Excerpt, records: NonNullable<Excerpt["history"]> }) {
  const relation = { earlier: "较早", later: "较晚", sameTime: "时间相同，先后不明" }
  const panel = useRef<HTMLElement>(null)
  useEffect(() => { panel.current?.scrollIntoView({ block: "nearest" }) }, [])
  return <section className="history-panel" ref={panel} data-testid="history-panel" aria-label="同址记录">
    {!records.length ? <p className="fine">当前查找范围内没有可对照的同址记录。</p> : <>
      <p className="fine">同一网址的不同记录。段号按各自版本标注，段落不一定对应。</p>
      {records.map((item, i) => <div className="history-pair" key={i}>
        <div data-testid="selected" data-at={card.at}>
          <strong>选中版本</strong>
          <time>{timestamp(card.at)}</time>
          <bdi>{card.title}</bdi>
          {item.selected && <p><span className="fine">第 {item.selected.index + 1} 段</span><Passage {...item.selected} /></p>}
          {!item.selected && item.other && <p className="fine">此版本没有第 {item.other.index + 1} 段。</p>}
        </div>
        <div data-testid="reference" data-at={item.at}>
          <strong>只读参考 · {relation[item.relation]}</strong>
          <time>{timestamp(item.at)}</time>
          <bdi>{item.title}</bdi>
          {item.other && <p><span className="fine">第 {item.other.index + 1} 段</span><Passage {...item.other} /></p>}
          {!item.other && item.selected && <p className="fine">此版本没有第 {item.selected.index + 1} 段。</p>}
          {!item.selected && !item.other && <p className="fine">记录的正文相同，标题不同。</p>}
        </div>
      </div>)}
    </>}
  </section>
}

function ExcerptDetails({ card, enabled, busy, used, open }: {
  card: Excerpt, enabled: boolean, busy?: boolean, used: boolean, open: () => void,
}) {
  const [context, setContext] = useState(false)
  const [history, setHistory] = useState(false)
  const showing = context && card.context
  return <>
    <div aria-live="polite">
      <h3 data-testid="title"><bdi>{card.title}</bdi></h3>
      {card.titleOnly
        ? <p className="fine" data-testid="title-only">线索匹配标题。可打开原页，无法据此定位到正文段落。</p>
        : showing ? <Context card={card} parts={showing} />
        : <blockquote data-testid="quote"><bdi>{card.quote}</bdi></blockquote>}
    </div>
    <div className="card-bottom">
      {!enabled && <span className="fine"><History />当时的记录</span>}
      {enabled && !card.titleOnly && <button className="plain" data-testid="context" aria-expanded={context}
        disabled={busy} onClick={() => {
          setContext(!context)
          if (!context) send({ type: "context", key: card.key })
        }}>
        <BookOpen />{context ? "收起上下文" : "查看上下文"}<ChevronDown />
      </button>}
      {enabled && <button className="plain" data-testid="history" aria-expanded={history}
        disabled={busy} onClick={() => {
          setHistory(!history)
          if (!history) send({ type: "history", key: card.key })
        }}>
        <History />{history ? "收起同址记录" : "同址记录"}<ChevronDown />
      </button>}
      <button className="link" data-testid="open" aria-describedby="open-note" disabled={busy || used}
        onClick={open}>{used ? "再次查找后可重开" : <>打开原页<ArrowUpRight /></>}</button>
    </div>
    {((context && !card.context) || (history && !card.history)) &&
      <p role="status" className="fine inline"><LoaderCircle className="spin" />正在读取本机记录…</p>}
    {history && card.history && <HistoryPanel card={card} records={card.history} />}
  </>
}

function Evidence({ card: source, busy, period, enabled }: {
  card: Card, busy?: boolean, period: Answer["period"], enabled: boolean,
}) {
  const [selected, select] = useState(0)
  const [comparing, compare] = useState(false)
  const [opened, setOpened] = useState<string[]>([])
  const versions = [source, ...(source.alternates ?? [])]
  const differentTitles = versions.some(v => v.title !== source.title)
  const matchCount = source.matchCount ?? versions.length
  const card = versions[selected]
  const used = card.used || opened.includes(card.key)
  return <article className="panel evidence" data-testid="card" data-url={source.url} data-at={card.at}>
    <div className="meta">
      <div className="source"><Globe2 /><bdi>{source.url.replace(/^https?:\/\//, "")}</bdi></div>
      <span><time dateTime={new Date(card.at).toISOString()}>{timestamp(card.at)} 前台出现</time>
        {period === "prefer" && <span className={card.within ? "match" : "conflict"}>
          {card.within ? "符合上周线索" : "时间不在上周"}
        </span>}
      </span>
    </div>
    {versions.length > 1 && <div className={comparing ? "versions comparing" : "versions"}
      role="group" aria-label="选择当时的版本">
      <div className="version-head fine">同一网址有 {matchCount} 个版本符合线索
        {matchCount > versions.length && "，仅列出前三个"}
        <button className="link" data-testid="compare" aria-expanded={comparing}
          onClick={() => compare(!comparing)}>{comparing ? "收起对照" : "对照引文"}</button>
      </div>
      {versions.map((v, i) => <button key={v.key} className={selected === i ? "soft" : "plain"}
        data-testid="version" aria-pressed={selected === i} disabled={busy} onClick={() => select(i)}>
        <span className="version-date"><span>{i+1}</span>{timestamp(v.at)}{comparing && selected === i && <Check />}</span>
        {comparing && <>
          {differentTitles && !v.titleOnly && <strong><bdi>{v.title}</bdi></strong>}
          <bdi data-testid="compare-quote">{v.titleOnly && "标题匹配 · "}{v.quote}</bdi>
        </>}
      </button>)}
    </div>}
    <ExcerptDetails key={card.key} card={card} enabled={enabled} busy={busy} used={used}
      open={() => {
        setOpened([...opened, card.key])
        send({ type: "open", key: card.key })
      }} />
  </article>
}

function Empty({ title, text, kind }: { title: string, text: string, kind?: string }) {
  return <div className="empty" data-testid={kind} role="status">
    <div className="emblem"><FileSearch /></div>
    <h2>{title}</h2>
    <p>{text}</p>
  </div>
}

function Pagination({ answer, busy }: { answer: Answer, busy?: boolean }) {
  const { page = 1, hasMore, cursor } = answer
  if (!cursor || (!hasMore && page === 1)) return null
  return <nav className="pagination" aria-label="查找结果翻页">
    {page > 1 && <button className="soft" data-testid="previous-page" disabled={busy}
      onClick={() => send({ type: "page", cursor, direction: "previous" })}><ArrowLeft />上一页</button>}
    <span className="fine" role="status">第 {page} 页{!hasMore && " · 已是末页"}</span>
    {hasMore && <button className="soft" data-testid="next-page" disabled={busy}
      onClick={() => send({ type: "page", cursor, direction: "next" })}>继续查找<ArrowRight /></button>}
  </nav>
}

function Matches({ answer, state, available, reset, retry, noRecords }: {
  answer: Answer, state: State, available: Site[], reset: () => void, retry?: () => void, noRecords: boolean,
}) {
  const { cards, period, start, end, ambiguous, uncovered, page } = answer
  const heading = useRef<HTMLDivElement>(null)
  const current = useRef(page)
  useEffect(() => {
    if (current.current !== page) {
      current.current = page
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: "start" })
    }
  }, [page])
  const gaps = answer.pausedHosts
  const week = period === "week" || period === "prefer"
  const unavailable = available.filter(site => site.capture !== "ready")
  const late = start == null ? [] : available.filter(site => site.since != null && site.since > start)
  if (answer.guidance === "choosePeriod") {
    return <Empty kind="refine" title="请选择一个查找时段"
      text="线索里同时有今天和上周。请在上方选择「今天」「只看上周」或「不限时间」。要找原文中的时间词，可以给那句话加引号。" />
  }
  if (answer.guidance && !uncovered) {
    const long = answer.guidance === "shorten"
    return <Empty kind="refine"
      title={long ? "请缩短查找线索" : "还需要一个关键词"}
      text={long ? "这次还没开始查找。试试标题中的几个词或一句短引文。" :
        "这次还没开始查找。请输入至少两个连续汉字，如“图二”，或一个英文单词。可以另外选择时段。"}
    />
  }
  if (cards.some(card => !available.some(site =>
      card.url.startsWith("https://" + site.host + "/articles/")))) {
    return <p role="alert" className="message warning">无法核实查询范围，请重新打开曾见。</p>
  }
  return <>
    <div className="summary" role="status" tabIndex={-1} ref={heading}>
      {start != null && end != null && <>
        <CalendarDays />
        {period === "prefer" ? "优先上周" : week ? "只看上周" : "查找时段"}
        <span>{day.format(start)}{day.format(start) !== day.format(end - 1) && " – " + day.format(end - 1)}</span>
      </>}
      {start == null && <span>全部可查时段</span>}
      {period !== "all" && <button className="link" data-testid="remove-period"
        disabled={state.busy && !state.reading} onClick={reset}><X />去掉时间</button>}
    </div>
    {week && !uncovered && late.length > 0 && <p className="message warning" data-testid="partial-week">
      <CircleAlert /><span>{late.map(site => site.host).join("、")} 未覆盖完整的上周。本次授权前的访问没有补录。</span>
    </p>}
    {gaps?.length && !uncovered && <p className="message warning" data-testid="pause-gap">
      <Pause /><span>{gaps.join("、")} {week ? "上周" : period === "today" ? "今天" : "在保留期内"}曾暂停记录。暂停期间打开的文章不会补录。</span>
    </p>}
    {answer.incompleteHistory && <p className="message warning"><CircleAlert />部分时段的暂停情况无法核实。</p>}
    {(!uncovered || cards.length > 0) && <p className="result-hint" id="open-note">
      {/(?:“[^”]+”|"[^"]+")/.test(answer.query) && "同一版本须包含每段引文，引号外的关键词仅辅助排序。"}
      只核对了文字，未保存图片。
      {cards.length > 0 && <>{answer.cursor && "可离线查阅记录。"}打开原页会访问原网站。
        {state.paused && <span className="pause-note" data-testid="pause-open"><Pause />
          暂停期间，打开原页仅临时核实位置，不新增记录，也不延长保存期限。
        </span>}
      </>}
    </p>}
    {retry ? <div role="status" data-testid="new-records" className="message warning recovery">
      <History /><p>上次查找后有了新记录。用当前线索再查一次吧。</p>
      <button className="soft" data-testid="retry" disabled={state.busy} onClick={retry}>重新查找</button>
    </div> : !cards.length ? <Empty kind={uncovered ? "uncovered" : "no-match"}
      title={uncovered ? (week && !gaps ? "当前可查站点上周还没开始记录" : "这段时间没有可查记录") :
        noRecords ? "当前范围内还没有记录" :
        gaps ? "现有记录中没有匹配的文章" : "已查找，没有匹配的文章"}
      text={uncovered ? (gaps ? (late.length ? "本次授权前的访问没有补录，授权后一直暂停记录。" :
        "这段时间一直暂停记录。") + "可以去掉时间限制，查找其他时段的记录。" :
        "可以去掉时间限制，查找已有记录。") :
        noRecords && period === "week" ? "新打开的文章不会补入上周。去掉时间限制后可以查找其他时段。" :
        noRecords && unavailable.length ? "请先确认站点已就绪，再重新打开文章。" :
        noRecords && state.paused ? "恢复记录后，请在前台重新打开受支持的文章。" :
        noRecords ? "曾见只记录授权并准备好之后的新访问。请在前台重新打开受支持的文章。" :
        "试试标题中的词或文中原句。未记录的页面无法查找。"}
    /> : <>
      {ambiguous && cards.length > 1 && <p className="message"><CircleAlert />有多篇文章符合线索，
        {new URL(cards[0].url).host === new URL(cards[1].url).host
          ? "你还记得标题或文中的其他词吗？" : "你还记得是哪个站点吗？"}</p>}
      {uncovered && <p className="message warning">部分时段没有可查记录，以下仅展示可用的来源。</p>}
      <Pagination answer={answer} busy={state.busy} />
      {cards.slice(0, 3).map(card => <Evidence key={card.key} card={card} busy={state.busy}
        enabled={!!answer.cursor} period={period} />)}
    </>}
  </>
}

function Finder({ state, confirm }: { state: State, confirm?: Confirm }) {
  const { popup, busy, result } = state
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const [period, setPeriod] = useState<Period>("auto")
  const [host, setHost] = useState("")
  const [submitted, setSubmitted] = useState(false)
  const [searchedCount, setSearchedCount] = useState(0)
  const available = state.sites.filter(s => s.enabled && (!popup || s.host === state.current))
  const recordCount = (scope: string) => available.reduce((total, site) =>
    scope && scope !== site.host ? total : total + (site.count ?? 0), 0)
  const selected = available.filter(s => !host || s.host === host)
  const failed = selected.filter(s => s.capture === "failed")
  const enabled = selected.length > 0
  const held = !popup && state.sites.some(needsConfirmation)
  const blocked = busy && (!state.reading || !result)
  const ready = enabled && !blocked && !!query.trim()
  const expired = ready && submitted && !state.error && state.expired
  const active = enabled && submitted && !state.error && !state.repair && !state.expired && result?.query === query.trim()
    && (period === "auto" || period === result.period) && (result.restrictTo ?? "") === host
  // Use the resolved window and service clock. The extension's clock can differ.
  const newRecords = active && !result.cards.length && !result.guidance && !result.uncovered &&
    (result.period === "all" || result.period === "prefer" || (result.period === "today" &&
      state.asOf != null && result.start != null && result.end != null && state.asOf >= result.start && state.asOf < result.end)) &&
    recordCount(host) > searchedCount

  function find(next: Period, site = host) {
    if (!ready) return
    setSearchedCount(recordCount(site))
    setSubmitted(true)
    send({ type: "search", query: query.trim(), period: next, restrictTo: site || undefined })
  }

  function edit(value: string) {
    if (submitted) send({ type: "dismiss" })
    setSubmitted(false)
    setQuery(value)
  }

  function selectPeriod(next: Period) {
    setPeriod(next)
    if (active) find(next)
    else input.current?.focus()
  }

  return <>
    <div className="masthead">
      <div className="wrap">
        {!popup && <div className="hero">
          <div>
            <h1>想找回哪篇文章？</h1>
            <p>写下还记得的词句，也可以加上大致时间。</p>
          </div>
          <Illustration />
        </div>}
        <form role="search" className="search-bar" autoComplete="off"
          onSubmit={event => { event.preventDefault(); find(period) }}>
          <Search />
          <input ref={input} data-testid="query" aria-label={popup ? "搜索本站文章" : "搜索已授权站点的文章"}
            placeholder={!enabled ? held ? "请先确认站点权限" : "请先选择要记录的站点" :
              popup ? "查找本站的标题、原句…" : "输入标题、原句或记得的关键词…"}
            value={query} maxLength={160} autoComplete="off" spellCheck={false} autoCorrect="off"
            autoCapitalize="off" disabled={!enabled || (busy && !state.reading)} onChange={event => edit(event.target.value)} />
          {query && <button type="button" className="icon" data-testid="clear" aria-label="清空线索"
            disabled={busy && !state.reading} onClick={() => {
            edit("")
            setPeriod("auto")
            setHost("")
            input.current?.focus()
          }}><X /></button>}
          <button className="primary" data-testid="search" disabled={!ready}>
            {blocked && <LoaderCircle className="spin" />}查找
          </button>
        </form>
      </div>
    </div>
    <div className="wrap">
      <div className="toolbar">
        <div className="periods" role="group" aria-label="查找时段">
          {periods.map(([value, label]) =>
            <button key={value} className="plain" data-testid={"period-" + value}
              disabled={!enabled || blocked} aria-pressed={period === value}
              onClick={() => selectPeriod(value)}>{label}</button>)}
        </div>
        {!popup && available.length > 1 && <label className="site-filter">
          <Globe2 />
          <select data-testid="site-filter" value={host} aria-label="查找站点" disabled={blocked}
            onChange={event => {
              const next = event.target.value
              setHost(next)
              if (active) find(period, next)
            }}>
            <option value="">全部可查站点</option>
            {available.map(site => <option value={site.host} key={site.host}>{site.host}</option>)}
          </select>
        </label>}
        {!popup && <span className="fine inline"><ShieldCheck />仅在本机查找</span>}
      </div>
      <div className="columns">
        <section className="results" aria-label="查找结果" aria-busy={busy}
          data-testid="results" data-period={active ? result.period : undefined}>
          <Messages state={state} />
          {!popup && failed.length > 0 && <p role="status" className="message warning">
            <CircleAlert /><span>{failed.map(s => s.host).join("、")} 暂时无法记录新文章或核实原段。
              可查已有记录，请在「记录站点」中重试准备。</span>
          </p>}
          {!popup && state.error && submitted && available.length > 1 &&
            <p className="result-hint">可以选择其他站点，再点「查找」单独查询。</p>}
          {!popup && enabled && available.length < state.sites.length && <p role="status" className="message">
            <LockKeyhole /><span>仅查找 {available.map(site => site.host).join("、")} 的记录。
              {held ? "其余站点需在「记录站点」中确认权限。" : "未授权的站点不参与查找。"}
            </span>
          </p>}
          {expired ? <div role="status" data-testid="expired" className="message warning recovery">
            <History /><p>上次查找的结果已失效。可用当前线索重新查找。</p>
            <button className="soft" data-testid="retry" onClick={() => find(period)}>重新查找</button>
          </div> : active ? <Matches answer={result} state={state} available={selected} reset={() => selectPeriod("all")}
            noRecords={searchedCount === 0} retry={newRecords ? () => find(period) : undefined} />
            : !popup && !state.error && !state.repair && !busy && (
              enabled ? <Empty title="可查找已授权站点的记录" text="用文中的一两个关键词开始查找。按线索搜索时，“上周”会优先显示上周出现的文章。" />
              : held ? <Empty title="旧记录已锁定" text="请在「记录站点」中选择继续使用旧记录或忘记本站。" />
              : <Empty title="先选择要记录的站点" text="允许记录后，重新打开一篇受支持的文章。等弹窗提示已记录，就能在这里查找。" />
            )}
        </section>
        {!popup && confirm && <Sources state={state} confirm={confirm} />}
      </div>
    </div>
  </>
}

function Settings({ state, confirm }: { state: State, confirm: Confirm }) {
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  return <div className="wrap settings">
    <h1>记录设置</h1>
    <p>浏览器历史与曾见的本机副本独立保存。清除副本不会修改源站或浏览器历史。</p>
    <Messages state={state} />
    <div className="columns">
      <section className="panel controls">
        <h2><Trash2 />清除本机记录</h2>
        <p>按本地日期选择时段，包含开始日和结束日。清除覆盖所有站点{state.sites.some(needsConfirmation) && "，包括已锁定的记录"}，不改动授权和暂停状态。</p>
        <form onSubmit={event => {
          event.preventDefault()
          const start = new Date(from + "T00:00:00")
          const end = new Date(to + "T00:00:00")
          end.setDate(end.getDate() + 1)
          if (!(start < end)) return
          confirm({
            title: "清除这段时间的记录？",
            detail: "将清除所有站点从 " + from + " 到 " + to + " 的本机记录。此操作无法撤销。",
            command: { type: "forget", start: +start, end: +end },
          })
        }}>
          <label>开始日期<input type="date" required value={from} max={to}
            data-testid="from" onChange={e => setFrom(e.target.value)} /></label>
          <label>结束日期<input type="date" required value={to} min={from}
            data-testid="to" onChange={e => setTo(e.target.value)} /></label>
          <button className="soft" data-testid="forget-range" disabled={!from || !to || state.busy}>清除所选时段</button>
        </form>
        <div className="row">
          <div><h3>清空本机记录</h3><p>所有站点的记录都将删除，无法恢复。</p></div>
          <button className="danger" data-testid="forget-all" disabled={state.busy} onClick={() => confirm({
            title: "全部清除？",
            detail: "将清除所有站点的本机记录，无法撤销。站点授权和暂停状态保持不变。",
            command: { type: "forget" },
          })}>全部清除</button>
        </div>
        {!state.repair && <div className="row">
          <div><h3>修复查找功能</h3><p>只重建当前可查站点的索引。锁定的记录需先确认权限。</p></div>
          <Rebuild busy={state.busy || !state.sites.some(s => s.enabled)} />
        </div>}
      </section>
      <Sources state={state} confirm={confirm} />
    </div>
    <p className="fine inline"><Laptop />连接断开时，仍可从 Windows 开始菜单的本机维护工具清除记录。</p>
  </div>
}

function ConfirmationDialog({ action, dismiss }: { action: Confirmation, dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} aria-labelledby="confirm-title" aria-describedby="confirm-detail" onCancel={dismiss}>
    <h2 id="confirm-title">{action.title}</h2>
    <p id="confirm-detail">{action.detail}</p>
    <div className="actions">
      <button className="soft" data-testid="cancel" onClick={dismiss}>取消</button>
      <button className="danger" data-testid="confirm" onClick={() => {
        dismiss()
        send(action.command)
      }}>确认清除</button>
    </div>
  </dialog>
}

function Visit({ state, site }: { state: State, site: Site }) {
  if (site.capture === "failed") return <div className="message warning recovery">
    <CircleAlert /><p>暂时无法记录新文章或核实原段。已有记录仍可查。</p>
    <RetryCapture site={site} busy={state.busy} />
  </div>
  const visit = state.visit
  return <p className="capture" role="status" data-testid="visit" data-visit={visit}>
    {site.capture === "preparing" ? "正在准备记录，请稍候。" :
      state.paused ? "已暂停记录，仅查本站已有记录。" :
      visit === "saved" ? <><Check />已记录，可在本站查找标题或原句。</> :
      visit === "checking" ? "正在核实，尚未确认保存。" :
      visit === "skipped" ? "未记录。未能确认页面符合公开文章格式并保持在前台。" :
      visit === "unconfirmed" ? "未确认保存。请检查连接和本机存储，再查找原句。" :
      visit === "outside" ? "此地址不在公开文章范围内，仅查本站已有记录。" :
      visit === "verification" ? "本次打开仅核实原段，没有新增记录。" :
      "未确认本页已记录。请在前台重新打开受支持的文章，当前页不会补录。"}
  </p>
}

function Popup({ state }: { state: State }) {
  const site = state.sites.find(s => s.host === state.current)
  if (!site) return <main className="welcome">
    <Illustration />
    <h1>当前页面不在记录范围</h1>
    <p>曾见只支持指定的公开测试文章。打开完整搜索，可以选择站点或查找之前的记录。</p>
    <Messages state={state} />
  </main>
  return <main className="site-popup">
    <h1><Globe2 /><bdi>{site.host}</bdi></h1>
    {site.removing ? <p role="status">正在清理记录并移除站点权限…</p> : needsConfirmation(site) ? <>
      {(state.error || state.repair) && <Messages state={state} />}
      <p className="message warning" role="status"><LockKeyhole />
        本站记录已锁定，请打开「完整搜索」确认权限或忘记本站。
      </p>
    </> : !site.enabled ? <>
      <p className="fine">尚未授权 · 只支持公开测试文章</p>
      <Messages state={state} />
      <Consent paused={state.paused} />
      <Grant site={site} busy={state.busy} popup />
    </> : <>
      <Visit state={state} site={site} />
      <Finder state={state} />
    </>}
  </main>
}

function Workspace({ state, settings }: { state: State, settings: boolean }) {
  const [action, confirm] = useState<Confirmation>()
  if (state.popup) return <Popup state={state} />
  return <main>
    {settings ? <Settings state={state} confirm={confirm} /> : <Finder state={state} confirm={confirm} />}
    {action && <ConfirmationDialog action={action} dismiss={() => confirm(undefined)} />}
  </main>
}

function App({ state }: { state: State | null }) {
  const [settings, setSettings] = useState(false)
  const [requestedPair, setRequestedPair] = useState(false)
  if (requestedPair && state?.popup && state.connected && state.paired && !state.current) {
    return <>
      <header><div className="wrap bar"><Brand /></div></header>
      <main className="welcome">
        <Illustration />
        <h1>已与本机配对</h1>
        <p>接下来，在完整搜索页选择允许记录的站点。打开文章前，你可以先了解保存和清除方式。</p>
        <Messages state={state} />
        <button className="primary" data-testid="launch" disabled={state.busy}
          onClick={() => send({ type: "launch" })}>打开完整搜索<ArrowUpRight /></button>
      </main>
    </>
  }
  // Keep the chosen view, but discard queries, cards and pending confirmations on a new grant.
  const scope = state?.sites.map(s => s.host + "/" + (s.enabled ? s.since : needsConfirmation(s) ? "held" : "off")).join(";")
  return <>
    <Header state={state} settings={settings} toggle={() => {
      if (!settings && (state?.result || state?.reading || state?.landing)) send({ type: "dismiss" })
      setSettings(!settings)
      window.scrollTo(0, 0)
    }} />
    {state?.paired && state.connected
      ? <Workspace key={scope} state={state} settings={settings} />
      : <Start state={state} pair={() => {
          setRequestedPair(true)
          send({ type: "pair" })
        }} />}
  </>
}

const root = createRoot(document.getElementById("root")!)
const popup = location.pathname.endsWith("/popup.html")
document.body.classList.toggle("popup", popup)
root.render(<App state={null} />)
let retired = false
const bridge = connect(state => {
  if (retired) return
  if (state.popup !== popup) return leave()
  flushSync(() => root.render(<App state={state} />))
})
function send(command: Command) {
  if (!retired) bridge.send(command)
}

// A restored document must never reconstruct a previous query or reuse a live channel.
function leave() {
  if (retired) return
  retired = true
  flushSync(() => root.render(<main className="welcome">
    <Brand /><h1>此页面已锁定</h1><p>请从 Chrome 工具栏重新打开曾见。</p>
  </main>))
  bridge.close()
}
window.addEventListener("pagehide", leave)
document.addEventListener("freeze", leave)
