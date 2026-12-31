export const sites = ['alpha.test', 'beta.test']
export type Card = {
  key: string
  url: string
  title: string
  quote: string
  at: number
  within: boolean
}
export type Period = 'all' | 'today' | 'week'
export type State = {
  popup: boolean
  connected: boolean
  paired: boolean
  paused: boolean
  sites: {host: string; enabled: boolean; held?: boolean; since?: number; count?: number}[]
  current?: string
  notice?: string
  error?: string
  busy?: boolean
  pairCode?: string
  result?: {
    cards: Card[]
    ambiguous: boolean
    period: Period | 'prefer'
    start: number | null
    end: number | null
    uncovered: boolean
    query: string
  }
  landing?: 'located' | 'changed' | 'unknown'
  saved?: boolean
}
export type Command =
  | {type:'pair'|'launch'|'refresh'|'rebuild'}
  | {type:'search';query:string;period:'auto'|Period}
  | {type:'grant'|'revoke';host:string}
  | {type:'pause';paused:boolean}
  | {type:'open';key:string}
  | {type:'forget';host?:string;start?:number;end?:number}

export function connect(render: (state: State) => void) {
  const popup = location.pathname === '/popup.html'
  let closed = false
  const port = chrome.runtime.connect({name: 'ui'})
  let state: State = {popup,connected:false,paired:false,paused:false,sites:[]}
  function lock() {
    if (closed) return
    closed = true
    render({popup,connected:false,paired:false,paused:false,sites:[],error:'会话已结束，请从扩展重新打开。'})
    port.disconnect()
  }
  window.addEventListener('pagehide', lock, {once:true})
  port.onDisconnect.addListener(lock)
  port.onMessage.addListener((next: State) => {
    if (!closed) render(state = next)
  })
  return {
    send(cmd: Command) {
      if (closed) return
      if (cmd.type === 'search' || cmd.type === 'forget' || cmd.type === 'revoke') {
        render(state = {...state, busy:true, result:undefined, landing:undefined})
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
    close() {
      window.removeEventListener('pagehide', lock)
      closed = true
      port.disconnect()
    },
  }
}
