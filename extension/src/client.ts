export const sites = ['alpha.test', 'beta.test']
type Passage = {index:number; text:string}
export type Excerpt = {
  key: string
  title: string
  quote: string
  titleOnly?: true
  at: number
  within: boolean
  used?: boolean
  context?: (Passage & {hit:boolean})[]
  history?: {
    at:number; title:string; relation:'earlier'|'later'|'sameTime'
    selected?:Passage; other?:Passage
  }[]
}
export type Card = Excerpt & {
  url: string
  matchCount?: number
  alternates?: Excerpt[]
}
export type Period = 'all' | 'today' | 'week'
export type Capture = 'preparing' | 'ready' | 'failed'
export type State = {
  popup: boolean
  connected: boolean
  screenLocked?: boolean
  paired: boolean
  paused: boolean
  sites: {host: string; enabled: boolean; held?: boolean; removing?: boolean; since?: number; count?: number; capture?: Capture}[]
  current?: string
  notice?: string
  error?: string
  repair?: boolean
  expired?: boolean
  busy?: boolean
  reading?: boolean
  asOf?: number
  pairCode?: string
  result?: {
    cards: Card[]
    page?: number
    cursor?: string
    hasMore?: boolean
    guidance?: 'addWords' | 'shorten' | 'choosePeriod'
    ambiguous: boolean
    period: Period | 'prefer' | 'auto'
    start: number | null
    end: number | null
    uncovered: boolean
    pausedHosts?: string[]
    incompleteHistory?: boolean
    query: string
    restrictTo?: string
  }
  landing?: 'located' | 'changed' | 'unknown'
  landingTarget?: {url:string; at:number; title:string; quote:string; version?:number}
  visit?: 'checking' | 'saved' | 'skipped' | 'unconfirmed' | 'outside' | 'verification'
}
export type Command =
  | {type:'pair'|'launch'|'refresh'|'rebuild'}
  | {type:'search';query:string;period:'auto'|Period;restrictTo?:string}
  | {type:'grant'|'revoke'|'prepare';host:string}
  | {type:'pause';paused:boolean}
  | {type:'open';key:string}
  | {type:'page';cursor:string;direction:'next'|'previous'}
  | {type:'context'|'history';key:string}
  | {type:'dismiss'}
  | {type:'forget';host?:string;start?:number;end?:number}

export function findExcerpt(result:State['result'], key:string) {
  const source = result?.cards.find(c => c.key === key || c.alternates?.some(a => a.key === key))
  const selected = source?.key === key ? source : source?.alternates?.find(a => a.key === key)
  return {source,selected}
}

export function connect(render: (state: State) => void) {
  const popup = location.pathname === '/popup.html'
  let closed = false
  let clearing = false
  const port = chrome.runtime.connect({name: 'ui'})
  const empty: State = {popup,connected:false,paired:false,paused:false,sites:[]}
  let state = empty
  function close() {
    if (closed) return
    closed = true
    // A frozen document can outlive its port. Drop its query, cards and keys
    // from this closure as well as clearing the rendered page.
    state = empty
    window.removeEventListener('pagehide', endSession)
    port.disconnect()
  }
  function lock(screenLocked = false) {
    if (closed) return
    close()
    render({...empty,screenLocked,error:clearing
      ? '会话已结束。清理尚未确认完成，请到维护入口核实。' : '会话已结束。'})
  }
  function endSession() { lock() }
  window.addEventListener('pagehide', endSession, {once:true})
  port.onDisconnect.addListener(endSession)
  port.onMessage.addListener((next: State) => {
    if (closed) return
    if (next.screenLocked) return lock(true)
    if (next.paired && !next.busy && (next.error || next.notice)) clearing = false
    render(state = next)
  })
  return {
    send(cmd: Command) {
      if (closed) return
      if (cmd.type === 'forget' || cmd.type === 'revoke') clearing = true
      if (cmd.type === 'context' || cmd.type === 'history') {
        const {selected} = findExcerpt(state.result,cmd.key)
        if (!selected) return
        delete selected[cmd.type]
        render(state = {...state,busy:true,reading:true})
      }
      if (cmd.type === 'search' || cmd.type === 'dismiss' || cmd.type === 'forget' || cmd.type === 'revoke') {
        render(state = {...state, busy:cmd.type !== 'dismiss', reading:false,
          result:undefined, landing:undefined, landingTarget:undefined, repair:false, expired:false})
      }
      if (cmd.type === 'grant') {
        if (!sites.includes(cmd.host)) return
        // Chrome requires the permission prompt to be issued directly from the click.
        chrome.permissions.request({origins:['https://' + cmd.host + '/*']})
          .then(ok => {
            if (closed) return
            if (ok) port.postMessage(cmd)
            else render({...state,error:'未允许该站点，不会记录。'})
          }).catch(() => {
            if (!closed) render({...state,error:'无法请求本站权限，请检查浏览器设置。'})
          })
      } else port.postMessage(cmd)
    },
    close,
  }
}
