/* DSH browser bundle. React comes from the host, so the editor and its draft
 * keep the same identity when the user switches between tasks. */
window.__ModuleLoader__.load({
  id: '@workthink/office-ui',
  factory(require) {
    const { createElement: h } = require('react')
    const workspacePath = location.protocol==='https:' &&
      /^(\/w-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})(?:\/|$)/.exec(location.pathname)?.[1]
    const base = workspacePath ? workspacePath + '/' : '/'

    function Mark({ size }) {
      return h('svg', {
        viewBox: '0 0 192 192', width: size, height: size, fill: 'none',
        'aria-hidden': 'true', 'data-workthink-mark': '',
      },
      h('path', {
        d: 'M80.3 51.1C86.7 43.8 104 24.2 114 36.1C118.9 41.8 118.3 49.9 120.5 56.5C123.5 54.4 126.5 52.5 129.9 51.1C152.5 42.3 153.6 63 156.7 78C167 78 179.4 81 182.7 92.2C184 96.5 185.1 115.3 179 116.2C173.4 116.9 176.8 105.6 171.9 100.8C166 95.1 157.1 97.7 150.1 98.2C149.8 94.5 149.6 90.8 148.6 87.3C145.6 76.4 134.7 73.5 124.6 76.1C120.2 77.2 116.2 79.5 112 80.7C111.7 77.5 111.5 74.1 110.9 70.8C106.3 45.5 84.1 73.5 75.6 78.9C74.4 73.3 75.6 53.6 72.7 50.7C69.5 47.6 64.1 52.4 61.6 54.5C57 58.3 52.9 62.8 49 67.3C45.2 71.8 41.9 76.9 37.1 80.2C36.3 75 35.1 66.5 36.3 61.4C37.8 54.4 51.4 38.5 56.7 33.2C60.3 29.7 68.6 21.3 74.1 23.5C82.4 26.8 80.5 44.2 80.3 51.1Z',
        fill: '#83ca41',
      }),
      h('path', {
        d: 'M71.7 169.2C43.5 169.2 4.3 148.8 8.3 115.6C10.7 95.2 27.7 81.6 47.9 83.3C53.1 83.7 58.7 85 62.9 88.2C71.4 94.7 68.9 109.7 59.2 113.9C50.2 117.8 46.8 108 39.7 110.8C36.9 111.9 34.9 114.4 34.2 117.3C31 129.3 43.7 138.1 52.8 142.5C79.7 155.6 113.1 153.8 140 141.9C150.5 137.3 159.7 130.9 167.7 122.7C169.6 120.7 173.4 114.7 176.9 116.7C179.9 118.6 175.6 123 174.3 124.7C169.1 131.6 162.8 137.8 156.1 143.2C132.9 161.8 101 169.2 71.7 169.2Z',
        fill: '#ff8621',
      }))
    }
    function Name() {
      return h('span', { 'data-workthink-name': '' },
        h('svg', { viewBox: '0 0 122 28', width: 105, height: 24, fill: 'none', 'aria-hidden': 'true' },
          h('g', { transform: 'translate(3.2,0) skewX(-7.5)' },
            h('g', { stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
              h('path', { d: 'M1.8 6.8 L4.6 19.3 C5.0 21.0 6.5 21.0 7.1 19.3 L9.9 10.8 C10.3 9.7 11.3 9.7 11.7 10.8 L14.4 19.3 C15.0 21.0 16.4 21.0 17.0 19.2 L20.5 6.5' }),
              h('ellipse', { cx: 27.9, cy: 15.9, rx: 4.9, ry: 5.3 }),
              h('path', { d: 'M37.4 10.8 V21.1 M37.6 14.7 C38.1 11.8 40.3 10.6 43.1 10.9' }),
              h('path', { d: 'M46.8 5.9 V21.1 M54.2 10.8 L47.2 16.0 M49.9 14.2 C51.5 16.5 53.0 19.0 54.7 21.1' }),
              h('path', { d: 'M58.8 7.0 Q64.8 5.8 71.0 6.7 M64.7 6.5 V21.1' }),
              h('path', { d: 'M74.2 5.9 V21.1 M74.4 14.8 C74.8 11.7 76.8 10.6 79.4 10.6 C82.0 10.6 83.6 12.2 83.6 15.0 V21.1' }),
              h('path', { d: 'M88.6 11.0 V21.1' }),
              h('path', { d: 'M93.5 10.8 V21.1 M93.7 14.8 C94.1 11.7 96.1 10.6 98.7 10.6 C101.3 10.6 102.9 12.2 102.9 15.0 V21.1' }),
              h('path', { d: 'M107.6 5.9 V21.1 M115.0 10.8 L108.0 16.0 M110.7 14.2 C112.3 16.5 113.8 19.0 115.4 21.1' })),
            h('path', {
              d: 'M88.6 5.1 C90.2 5.1 90.9 6.5 90.0 7.7 C89.4 8.5 87.8 8.5 87.3 7.6 C86.6 6.4 87.4 5.1 88.6 5.1 Z',
              fill: '#83ca41', transform: 'rotate(14 88.6 6.7)',
            })),
          h('path', {
            d: 'M60.2 25.0 C75.0 23.2 95.5 23.1 113.8 24.8 C95.5 24.4 75.0 24.5 60.2 25.0 Z',
            fill: '#ff8621', opacity: 0.92,
          })),
        // SidebarRoot marks brandIdentity aria-hidden (the outer button owns
        // aria-label), so this visually-hidden span preserves innerText for DOM/E2E checks.
        h('span', { 'data-workthink-sr': '' }, 'WorkThink'))
    }
    function Download({actionUrl}) {
      const [label,setLabel]=require('react').useState('下载')
      const source = new URL(actionUrl,document.baseURI)
      if (source.origin !== location.origin || ![base+'api/present.open','/api/present.open'].includes(source.pathname)) return null
      const href=base+'workthink/delivery'+source.search
      async function download(event) {
        event.preventDefault()
        if(label==='正在归档') return
        const link=event.currentTarget
        setLabel('正在归档')
        try {
          for(let i=0;i<8 && link.isConnected;i++) {
            if(i) await new Promise(resolve=>setTimeout(resolve,600))
            const result=await fetch(href,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(5000)})
            if(result.status===409) continue
            if(!result.ok || !link.isConnected) break
            const file=document.createElement('a')
            file.href=href
            file.download=''
            file.click()
            setLabel('下载')
            return
          }
        } catch { /* The employee can retry without leaving the card. */ }
        setLabel('暂无快照，重试')
      }
      return h('a', {href,onClick:download,download:'','data-workthink-download':'',
        title:'下载文件','aria-label':'下载文件'},
      h('svg',{width:15,height:15,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,
        strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
      h('path',{d:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'})), label)
    }
    function FileHistory({close}) {
      const {useEffect,useRef,useState}=require('react')
      const dialog=useRef(null)
      const [offset,setOffset]=useState(0)
      const [revision,refresh]=useState(0)
      const [data,setData]=useState(null)
      useEffect(()=>{
        const element=dialog.current
        element.showModal()
        return ()=>element.close()
      },[])
      useEffect(()=>{
        const controller=new AbortController()
        setData(null)
        fetch(base+'platform/files?offset='+offset,{signal:controller.signal,cache:'no-store'})
          .then(async response=>{
            if (!response.ok) throw Error()
            const list=await response.json()
            if(!controller.signal.aborted) setData(list)
          }).catch(()=>{ if (!controller.signal.aborted) setData({failed:true}) })
        return ()=>controller.abort()
      },[offset,revision])
      const button=(label,onClick,disabled=false)=>h('button',{type:'button',onClick,disabled},label)
      const time=new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
      const size=bytes=>bytes<1024 ? bytes+' B' : bytes<1048576 ? (bytes/1024).toFixed(1)+' KB' :
        (bytes/1048576).toFixed(1)+' MB'
      return h('dialog',{ref:dialog,'data-workthink-history':'','aria-label':'文件记录',onCancel:close},
        h('header',null,h('strong',null,'文件记录'),button('刷新',()=>refresh(v=>v+1)),button('关闭',close)),
        h('p',{role:'status'},!data?'正在读取…':data.failed?'无法读取记录，请重新进入工作区后重试。':
          data.error?'部分文件尚未归档。请保留工作副本并联系管理员。':
          data.pending?'正在保存文件版本，请稍后刷新。':'这里保留上传的原件和每次交付的成果。'),
        data?.files?.length===0 && h('p',null,'还没有文件记录'),
        h('ul',null,...(data?.files??[]).map(file=>h('li',{key:file.id},
          h('div',null,h('b',{title:file.name},file.name),
            h('small',null,[file.kind==='original'?'上传原件':'交付成果','第 '+file.revision+' 版',
              time.format(new Date(file.created_at)),size(file.size_bytes)].join(' · '))),
          h('a',{href:base+'platform/files/'+file.id,download:'','aria-label':'下载 '+file.name+' 第 '+file.revision+' 版'},'下载')))),
        (offset>0||data?.more) && h('footer',null,button('上一页',()=>setOffset(offset-50),!offset),
          button('下一页',()=>setOffset(offset+50),!data?.more)))
    }
    const composers=new Map()
    function activeComposer() {
      const visible=[...composers.entries()].filter(([node])=>{
        const pane=node.closest('[data-content-phase]')
        return pane && pane.dataset.conversationVariant!=='embedded' && pane.getClientRects().length
      })
      if(visible.length!==1) throw Error('请先打开一个对话，再使用技能。')
      return visible[0][1]
    }
    function PlatformAccount({ wide }) {
      const { useState, useEffect } = require('react')
      const [busy, setBusy] = useState(false)
      const [failed, setFailed] = useState(false)
      const [resume, setResume] = useState(false)
      const [history, showHistory] = useState(false)
      const [libraryFailed, setLibraryFailed] = useState(false)
      async function library() {
        try {
          const {openLibrary}=await import(base+'platform/skills.js')
          openLibrary(item=>activeComposer()(item),()=>activeComposer()())
          setLibraryFailed(false)
        } catch {setLibraryFailed(true)}
      }
      const [archiveError,setArchiveError] = useState(false)
      useEffect(() => {
        let pending = false
        const controller = new AbortController()
        async function check() {
          if (pending || document.hidden) return
          pending = true
          try {
            const response = await fetch(base+'platform/session', { cache:'no-store',
              signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]) })
            if (response.status === 401) location.replace('/login')
            else if (response.ok || response.status === 409) {
              setResume(response.status === 409)
              if(response.ok) setArchiveError((await response.json()).archiveError)
            }
          } catch { /* A transient network error must not discard a local draft. */ }
          finally { pending = false }
        }
        const timer = setInterval(check,5000)
        let last=0
        const active=event=>{
          if (!event.isTrusted || Date.now()-last<12000) return
          last=Date.now()
          fetch(base+'platform/activity',{method:'POST',signal:controller.signal}).catch(()=>{})
        }
        for (const type of ['pointerdown','keydown','input']) document.addEventListener(type,active,true)
        document.addEventListener('visibilitychange',check)
        window.addEventListener('pageshow',check)
        return () => {
          controller.abort()
          clearInterval(timer)
          for (const type of ['pointerdown','keydown','input']) document.removeEventListener(type,active,true)
          document.removeEventListener('visibilitychange',check)
          window.removeEventListener('pageshow',check)
        }
      },[])
      async function signOut() {
        setBusy(true)
        try {
          const response = await fetch(base+'platform/logout',{method:'POST',signal:AbortSignal.timeout(8000)})
          if (response.ok) return location.replace('/login')
        } catch { /* Keep the workbench open until logout is confirmed. */ }
        setFailed(true)
        setBusy(false)
      }
      const action = (name, path, onClick) => h('button', {
        type:'button', 'data-workthink-account':'', title:name, 'aria-label':name, disabled:busy, onClick,
      }, h('svg', { viewBox:'0 0 24 24', width:16, height:16, fill:'none', stroke:'currentColor',
        strokeWidth:1.7, strokeLinecap:'round', strokeLinejoin:'round', 'aria-hidden':true },
      h('path',{ d:path })), wide && name)
      return h('div', null,
        resume && action('重新进入工作区','M20 7V3m0 4h-4m4 0a9 9 0 1 0 1 8',()=>location.replace('/')),
        !resume && action(libraryFailed?'技能库加载失败，重试':'技能库',
          'M3 4h6l3 2 3-2h6v15h-6l-3 2-3-2H3zM12 6v15M6 9h3m6 0h3',library),
        !resume && action(archiveError?'文件记录 · 归档异常':'文件记录',
          'M5 8v12h14V8M3 4h18v4H3zM10 12h4',()=>showHistory(true)),
        history && h(FileHistory,{close:()=>showHistory(false)}),
        // Settings → Account handles normal sign-out. Keep the gateway
        // fallback only while the workspace needs to be reopened.
        resume && action(failed ? '退出失败，点击重试' : '退出登录','M9 4H4v16h5M9 12h12m-5-5 5 5-5 5', signOut))
    }
    function ComposerBridge({ context, sessionId, inputActions, useInput }) {
      const { useEffect, useRef } = require('react')
      const entry = useRef(null)
      const state = useInput(input => input.phase !== 'plain' ? 'busy' : !input.draft.length ? 'empty' :
        input.draft.trimStart().startsWith('/') ? 'slash' : 'draft')
      useEffect(() => {
        const node = entry.current
        composers.set(node, item => {
          if (!item) return sessionId
          const binding = context.sessions.binding(sessionId)
          if (!binding || state === 'busy') throw Error('请先回到可编辑的对话。')
          if (state === 'slash') throw Error('草稿里已有命令，请先确认原来的内容。')
          const input = context.conversation.input.for(binding.ctx)
          const prompt = item.instruction ?? ('/' + item.name + ' ' + (item.prefix ?? '') + (state === 'empty' ? item.prompt ?? '' : ''))
          const span = { ...inputActions.captureInsertion(), start: 0, end: 0 }
          if (!inputActions.insertText(prompt, span)) throw Error('草稿已变化，请再试一次。')
          requestAnimationFrame(() => input.focus())
        })
        return () => { composers.delete(node) }
      }, [sessionId, context, inputActions, state])
      return h('span', { ref: entry, hidden: true })
    }

    function installShell(ctx) {
      if (typeof document === 'undefined' || !document.body) return
      const ATTR = 'data-wt-part'
      const LOCAL = /^[a-z][A-Za-z0-9]*$/
      const localName = token => {
        const sep = token.lastIndexOf('_')
        if (sep <= 0 || sep === token.length - 1) return null
        const tail = token.slice(sep + 1)
        return LOCAL.test(tail) ? tail : null
      }
      const regions = [
        {
          within: '[data-slot="root"]',
          rootParts: new Map([['frame', 'frame']]),
          parts: new Map([
            ['sidebarCol', 'sidebar-col'],
            ['centerCol', 'center-col'],
            ['mainPanel', 'main-panel'],
            ['bottomRow', 'bottom-row'],
          ]),
        },
        {
          within: '[data-slot="sidebar"]',
          rootParts: new Map([['root', 'sidebar-root'], ['collapsed', 'sidebar-collapsed']]),
          parts: new Map([
            ['logoRow', 'logo-row'],
            ['brand', 'sidebar-brand'],
            ['toggle', 'sidebar-toggle'],
            ['newSessionRow', 'new-session-row'],
            ['newSession', 'new-session'],
            ['newSessionContent', 'new-session-content'],
            ['newSessionLabel', 'new-session-label'],
            ['newSessionShortcut', 'new-session-shortcut'],
            ['scrollRegion', 'scroll-region'],
            ['scrollArea', 'scroll-area'],
            ['scrollFade', 'sidebar-scroll-fade'],
            ['panelList', 'panel-list'],
            ['panelEntry', 'panel-entry'],
            ['panelEntryActive', 'panel-entry-active'],
            ['panelRow', 'panel-row'],
            ['panelTitle', 'panel-title'],
            ['panelTrailing', 'panel-trailing'],
            ['panelUnpin', 'panel-unpin'],
            ['regionArea', 'region-area'],
            ['footArea', 'foot-area'],
            ['footerActions', 'footer-actions'],
            ['settingsArea', 'settings-area'],
          ]),
        },
        {
          within: '[data-slot="sidebar.settings"]',
          rootParts: null,
          parts: new Map([
            ['noticeRow', 'settings-notice-row'],
            ['triggerRow', 'settings-trigger-row'],
            ['trigger', 'settings-trigger'],
            ['label', 'settings-trigger-label'],
            ['triggerLabel', 'settings-trigger-label'],
          ]),
        },
        {
          within: '[data-slot="conversation.header"]',
          rootParts: null,
          parts: new Map([['header', 'conversation-header'], ['headerBlank', 'conversation-header-blank']]),
        },
        {
          within: '[data-composer-card]',
          rootParts: null,
          parts: new Map([['primary', 'composer-primary']]),
        },
      ]
      const anchors = regions.map(r => r.within).join(',')
      const active = new WeakMap()
      const inheritedOf = el => {
        for (let p = el.parentElement; p; p = p.parentElement) {
          const hit = active.get(p)
          if (hit) return hit
        }
        return []
      }
      const write = (el, list) => {
        if (!el.classList.length || !list.length) {
          if (el.hasAttribute(ATTR)) el.removeAttribute(ATTR)
          return
        }
        let found = null
        for (const region of list) {
          const direct = region.rootParts && el.parentElement?.matches(region.within)
          for (const token of el.classList) {
            const local = localName(token)
            if (!local) continue
            const part = region.parts.get(local) ?? (direct ? region.rootParts.get(local) : undefined)
            if (!part) continue
            found ??= new Set()
            found.add(part)
          }
        }
        const value = found ? [...found].sort().join(' ') : null
        if (!value) {
          if (el.hasAttribute(ATTR)) el.removeAttribute(ATTR)
        } else {
          if (el.getAttribute(ATTR) !== value) el.setAttribute(ATTR, value)
        }
      }
      const mark = (el, inherited) => {
        const list = inherited.slice()
        if (el.matches(anchors)) {
          for (const region of regions) {
            if (!list.includes(region) && el.matches(region.within)) list.push(region)
          }
        }
        write(el, list)
        active.set(el, list)
        for (const child of el.children) mark(child, list)
      }
      const setManagedTip = (el, enabled) => {
        if (enabled) {
          if (!el.hasAttribute('title') || el.hasAttribute('data-wt-tip')) {
            const tip = el.getAttribute('aria-label') || el.textContent?.trim()
            if (tip) {
              if (el.getAttribute('title') !== tip) el.setAttribute('title', tip)
              if (!el.hasAttribute('data-wt-tip')) el.setAttribute('data-wt-tip', '')
            }
          }
        } else if (el.hasAttribute('data-wt-tip')) {
          el.removeAttribute('title')
          el.removeAttribute('data-wt-tip')
        }
      }
      const syncTips = () => {
        const frame = document.querySelector('[data-wt-part~="frame"]')
        const sidebar = document.querySelector('[data-wt-part~="sidebar-root"]')
        const drawer = frame?.hasAttribute('data-sidebar-drawer') ?? false
        const collapsed = sidebar ? (sidebar.getAttribute(ATTR)?.split(' ').includes('sidebar-collapsed') ?? false) : false
        const desktopExpandedRail = !drawer && !collapsed
        const desktopRail = !drawer
        for (const el of document.querySelectorAll('[data-wt-part~="new-session"], [data-wt-part~="panel-row"]')) {
          setManagedTip(el, desktopExpandedRail)
        }
        for (const el of document.querySelectorAll('[data-wt-part~="settings-trigger-row"] [data-wt-part~="settings-trigger"][aria-haspopup="menu"]')) {
          setManagedTip(el, desktopRail)
        }
      }
      const syncRightHandle = () => {
        const rightHandle = document.querySelector('[data-wt-part~="frame"] > [data-side="rightbar"]')
        const frame = rightHandle?.parentElement
        const center = frame?.querySelector('[data-wt-part~="center-col"]')
        const rightbar = frame?.querySelector('[data-rightbar-col]')
        if (!rightHandle || !frame || !center || !rightbar) return
        const rightRect = rightbar.getBoundingClientRect()
        if (rightRect.width <= 0) {
          rightHandle.style.removeProperty('--wt-handle-offset')
          return
        }
        const cbLeft = frame.getBoundingClientRect().left + (parseFloat(getComputedStyle(frame).paddingLeft) || 0)
        const centerRight = center.getBoundingClientRect().right
        const gutterCenter = (centerRight + rightRect.left) / 2 - cbLeft
        const handleLeft = parseFloat(rightHandle.style.left)
        if (!Number.isFinite(handleLeft)) return
        const offset = `${(gutterCenter - handleLeft).toFixed(2)}px`
        if (rightHandle.style.getPropertyValue('--wt-handle-offset') !== offset) {
          rightHandle.style.setProperty('--wt-handle-offset', offset)
        }
      }
      ctx.effect(() => {
        document.body.setAttribute('data-workthink-shell', '')
        const observedResize = new Set()
        let observedHandle = null
        const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(syncRightHandle) : null
        const handleStyleObserver = new MutationObserver(syncRightHandle)
        const bindObservers = () => {
          if (resizeObserver) {
            const targets = new Set(document.querySelectorAll(
              '[data-wt-part~="frame"], [data-wt-part~="center-col"], [data-rightbar-col]'))
            for (const el of observedResize) {
              if (!targets.has(el)) { resizeObserver.unobserve(el); observedResize.delete(el) }
            }
            for (const el of targets) {
              if (!observedResize.has(el)) { resizeObserver.observe(el); observedResize.add(el) }
            }
          }
          const rightHandle = document.querySelector('[data-wt-part~="frame"] > [data-side="rightbar"]')
          if (rightHandle !== observedHandle) {
            handleStyleObserver.disconnect()
            observedHandle = rightHandle
            if (observedHandle) {
              handleStyleObserver.observe(observedHandle, { attributes: true, attributeFilter: ['style'] })
            }
          }
        }
        const syncAll = () => {
          bindObservers()
          syncTips()
          syncRightHandle()
        }
        mark(document.body, [])
        syncAll()
        const observer = new MutationObserver(records => {
          for (const record of records) {
            if (record.type === 'childList') {
              for (const node of record.addedNodes) {
                if (node instanceof Element) mark(node, inheritedOf(node))
              }
            } else if (record.type === 'attributes' && record.target instanceof Element) {
              mark(record.target, inheritedOf(record.target))
            }
          }
          syncAll()
        })
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['class', 'data-slot', 'data-composer-card', 'data-sidebar-drawer', 'data-sidebar-collapsed'],
        })
        return () => {
          observer.disconnect()
          resizeObserver?.disconnect()
          handleStyleObserver.disconnect()
          document.body.removeAttribute('data-workthink-shell')
          for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR)
          for (const el of document.querySelectorAll('[data-wt-tip]')) {
            el.removeAttribute('title'); el.removeAttribute('data-wt-tip')
          }
          for (const el of document.querySelectorAll('[data-side="rightbar"]')) {
            el.style.removeProperty('--wt-handle-offset')
          }
        }
      }, 'workthink: floating islands shell')
    }

    function apply(ctx) {
      installShell(ctx)
      function put(name, view, options = {}) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, view))
      }
      put('sidebar.brand.mark', Mark)
      put('sidebar.brand.name', Name)
      // This controls visibility only. Session authority stays in the gateway.
      const managed = workspacePath || /^w-[0-9a-f-]{36}\.localhost$/.test(location.hostname)
      if (managed) {
        put('sidebar.footer.action', PlatformAccount, { id:'workthink.account',order:100 })
        put('deliverables.file.actions', Download, { id:'workthink.download',order:10 })
        // Keep the forms and their staged drafts in DSH. Each card uses
        // its own native save/reset controls and subscribes to its settings.
        put('settings.section', ({renderSlot}) => h('div', {'data-workthink-runtime':''},
          ...[['agent-loop','Agent 循环'],['shell','Shell'],['subagent','子智能体']].map(([id,title]) =>
            h('section',{key:id,'data-plugin-item-detail':id},
              h('h3',null,title), renderSlot('plugins.item',{view:'page'},{only:id})))),
          {id:'workthink.runtime',order:21,label:()=>'运行设置',
            children:{'plugins.item':{kind:'list',scope:'root'}}})
      }
      put('conversation.hero.brand.mark', Mark)
      put('conversation.input.dock', props => h(ComposerBridge, { ...props, context: ctx }),
        { id: 'workthink.composer', order: 100 })
      const office = document.querySelector('link[data-workthink-office]')
      if (office) {
        const formats = office.dataset.workthinkOffice
        const React = require('react')
        // Durable, turn-local comparisons are produced by the successful
        // edit tool only. Replaying chat history never triggers another edit.
        const changesKey = 'workthink-office-changes'
        const selectionKey = 'workthink-office-selection'
        const active = new Map()
        const listeners = new Set()
        function subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
        function bindChange(reference, handler) {
          active.set(reference, handler)
          for (const update of listeners) update()
          return () => {
            if (active.get(reference) === handler) active.delete(reference)
            for (const update of listeners) update()
          }
        }
        function Change({ change, sessionId, openFile }) {
          const editor = React.useSyncExternalStore(subscribe, () => active.get(change.reference))
          return h('section', { className: 'wo-comparison', 'aria-label': '修改对比' },
            h('div', { className: 'wo-comparison-title' },
              h('strong', null, '修改对比'),
              h('span', { title: change.title }, change.title),
              editor?.sessionId === sessionId && h('button', {
                type: 'button', onClick() { openFile(editor.path); editor.locate() },
              }, '定位修改')),
            h('div', { className: 'wo-pair' },
              h('div', null, h('strong', null, '原文'), h('blockquote', null, change.before)),
              h('div', null, h('strong', null, '修改后'), h('blockquote', null, change.after))),
            h('div', { className: 'wo-explanation' }, h('strong', null, '修改说明'), h('p', null, change.reason)))
        }
        function Selection({ node }) {
          const [expanded, expand] = React.useState(false)
          return h('button', { className: 'wo-quote', type: 'button', title: node.data.text,
            'aria-expanded': expanded, onClick: () => expand(value => !value) },
          h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none',
            stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round' },
          h('path', { d: 'M3 1.5h6L13 5.5v9H3z M9 1.5v4h4 M5.5 8h5 M5.5 11h4' })),
          expanded ? node.data.text : '文档选区')
        }
        put('conversation.user.text.node', Selection, { key: selectionKey, priority: 100 })
        ctx.inject(['uiConversation'], fork => {
          fork.effect(() => fork.uiConversation.userText.register({
            id: selectionKey, order: -20,
            match(text, from) {
              const pattern = /^> 文档选区：“([^\n]*(?:\n> [^\n]*)*?)”\n> 选区编号 reference=[a-f0-9-]{36}\n> 只用 office_edit_selection 修改此选区，完成后保存。$/gm
              pattern.lastIndex = from
              const m = pattern.exec(text)
              if (m) return { id: selectionKey, start: m.index, end: pattern.lastIndex,
                data: { text: m[1].replaceAll('\n> ', '\n') } }
            },
          }), 'workthink: selection quote')
          fork.effect(() => fork.uiConversation.events.register({
            kind: changesKey,
            match(event) {
              if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
              if (event.type === 'tool/result' && event.data.meta?.workthinkOfficeChange &&
                !event.data.message?.isError) return { id: String(event.data.turn), role: 'update' }
              return null
            },
            start: (_, match) => ({ turn: match.event.data.turn, items: [] }),
            update({ state }, { event }) {
              const item = event.data.meta?.workthinkOfficeChange
              if (!item || !['reference', 'title', 'before', 'after', 'reason'].every(key => typeof item[key] === 'string')
                || state.items.some(row => row.reference === item.reference)) return state
              return { ...state, items: [...state.items, item] }
            },
            buildLocationData({ state }, scope, previous) {
              if (scope !== 'turn' || !state?.items.length) return null
              if (previous?.value === state.items) return previous
              return { kind: 'turn', turn: state.turn, key: changesKey, value: state.items }
            },
          }), 'workthink: office comparisons')
        })
        put('conversation.chat.turnTail', ({ turn, sessionId, openFile }) =>
          turn.data.get(changesKey)?.map(change => h(Change, {
            key: change.reference, change, sessionId, openFile,
          })) ?? null, { id: changesKey, order: 40 })
        const Editor = React.lazy(async () => {
          const { createEditor } = await import(base + 'workthink/office/view.js')
          return { default: createEditor(React, ctx, bindChange) }
        })
        ctx.inject(['betterSidebar'], fork => {
          function Viewer(props) {
            const [Fallback, select] = React.useState()
            if (Fallback) return h(Fallback, props)
            const sidebar = fork.betterSidebar
            const superdoc = managed && /\.docx$/i.test(props.path) && sidebar.isViewerEnabled('superdoc:docx') &&
              sidebar.getFileViewers().find(viewer => viewer.id === 'superdoc:docx')?.component
            return h(Editor, { ...props, fallback: superdoc && (() => select(() => superdoc)) })
          }
          fork.effect(() => fork.betterSidebar.registerFileViewer({
            id: 'workthink:office', title: 'Office 原生编辑',
            priority: 20, exts: formats.split(','), fetchStrategy: 'mediaUrl',
            component: props => h(React.Suspense, { fallback: '正在加载编辑器…' },
              h(Viewer, { key: props.scope.sessionId + ':' + props.path, ...props })),
          }), 'workthink: Office file viewer')
        })
      }
    }

    return { inject: ['slots', 'conversation', 'sessions'], apply }
  },
  meta: () => ({
    stylesheets: {
      'workthink.css': {
        text: () => `
          [data-workthink-mark] {
            display: block; flex-shrink: 0;
          }
          [data-chat-running] [data-workthink-running-mark] {
            width: calc(16px + var(--dsh-content-font-delta, 0px));
            height: calc(16px + var(--dsh-content-font-delta, 0px));
            contain: none; overflow: visible;
          }
          [data-workthink-running-mark] svg { display: block; overflow: visible; }
          @keyframes workthink-crown-wag {
            0%, 100% { transform: rotate(0deg) translateY(0); }
            35% { transform: rotate(-7deg) translateY(-3px); }
            70% { transform: rotate(4deg) translateY(1px); }
          }
          @keyframes workthink-arc-rock {
            0%, 100% { transform: rotate(0deg); }
            35% { transform: rotate(2deg); }
            70% { transform: rotate(-1.5deg); }
          }
          @media (prefers-reduced-motion: no-preference) {
            [data-chat-running]:not([data-holding]) [data-workthink-crown] {
              transform-box: fill-box; transform-origin: 48% 82%;
              animation: workthink-crown-wag 1.7s ease-in-out infinite;
            }
            [data-chat-running]:not([data-holding]) [data-workthink-arc] {
              transform-box: fill-box; transform-origin: 50% 60%;
              animation: workthink-arc-rock 1.7s ease-in-out infinite;
            }
          }
          [data-workthink-name] {
            position: relative; display: inline-flex; align-items: center;
            height: 24px; flex-shrink: 0; color: inherit;
          }
          [data-workthink-name] svg {
            display: block; height: 24px; width: auto;
          }
          [data-workthink-sr] {
            position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
            overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;
          }
          [data-workthink-download] {
            display: inline-flex; align-items: center; gap: 4px; padding: 5px 8px; font-size: 13px;
            border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; color: inherit;
            text-decoration: none; white-space: nowrap;
          }
          [data-workthink-download]:hover {background: color-mix(in srgb, currentColor 6%, transparent)}
          [data-workthink-runtime] h3 {font-size:15px;font-weight:600;margin:0 0 12px}
          [data-workthink-runtime] section + section {margin-top:24px}
          [data-workthink-account] {
            display: flex; align-items: center; gap: 8px; cursor: pointer;
            width: 100%; padding: 8px; min-height: 34px; border: 0; border-radius: 8px;
            color: var(--dsw-alias-label-secondary); background: transparent; font: inherit; font-size: 13px;
          }
          [data-workthink-account]:hover {background: color-mix(in srgb, currentColor 5%, transparent)}
          [data-workthink-account]:focus-visible {outline: 2px solid currentColor; outline-offset: -2px}
          [data-workthink-history] {
            position: fixed; margin: auto; width: min(520px,92vw); max-height: 82dvh;
            background: Canvas; color: CanvasText; border: 1px solid var(--dsw-alias-border-l2);
            border-radius: 14px; padding: 20px 24px; font: 14px/1.5 system-ui,sans-serif;
            box-shadow: 0 12px 36px #080e2120; overflow: auto;
          }
          [data-workthink-history]::backdrop {background: #11182752}
          [data-workthink-history] :is(header,footer,li) {display:flex;align-items:center;gap:12px}
          [data-workthink-history] strong {margin-right:auto;font-size:18px;font-weight:600}
          [data-workthink-history] :is(button,a) {
            color:inherit;text-decoration:none;cursor:pointer;padding:5px 8px;border-radius:6px;
            border:1px solid var(--dsw-alias-border-l2); background:transparent;font:inherit;
          }
          [data-workthink-history] button:disabled {opacity:.5}
          [data-workthink-history] :is(button,a):hover {background:color-mix(in srgb,currentColor 6%,transparent)}
          [data-workthink-history] ul {list-style:none;margin:0;padding:0}
          [data-workthink-history] p {margin:12px 0;color:var(--dsw-alias-label-secondary)}
          [data-workthink-history] li {padding:14px 0;border-top:1px solid var(--dsw-alias-border-l2)}
          [data-workthink-history] li div {flex:1;min-width:0}
          [data-workthink-history] b {display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
          [data-workthink-history] small {font-size:12px;color:var(--dsw-alias-label-secondary)}
        `,
      },
      'workthink-shell.css': {
        text: () => `
          /* WorkThink spatial shell: floating islands + frosted glass bottom composer.
             Pure monochrome neutral surfaces; no extra chrome, text, or accent colors. */
          body[data-workthink-shell] {
            --wt-canvas: #ececee;
            --wt-island: #ffffff;
            --wt-border: rgba(0, 0, 0, 0.085);
            --wt-divider: rgba(0, 0, 0, 0.06);
            --wt-island-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
            --wt-gap: 5px;
            --wt-rail: 46px;
            --wt-radius: 14px;
            --wt-composer-radius: 20px;
            --wt-glass-bg: rgba(255, 255, 255, 0.68);
            --wt-glass-blur: blur(20px) saturate(150%);
            --wt-glass-border: rgba(0, 0, 0, 0.11);
            --wt-glass-border-focus: rgba(0, 0, 0, 0.22);
            --wt-glass-edge: inset 0 1px 0 rgba(255, 255, 255, 0.92);
            --wt-glass-shadow:
              0 2px 6px rgba(0, 0, 0, 0.04),
              0 12px 32px -8px rgba(0, 0, 0, 0.1);
            --dsw-alias-bg-base: var(--wt-island);
            --dsw-specific-sidebar-fill: var(--wt-island);
            /* Monochrome grayscale hierarchy replacing DSH brand blue */
            --dsw-alias-state-business-primary: #18181b;
            --dsw-alias-state-business-tertiary: #ededf0;
            --dsw-alias-brand-primary-new-colorprimary-new-color: #18181b;
            --dsw-alias-button-info-fill: #18181b;
            --dsw-alias-button-info-hover: #333338;
            --dsw-specific-bubble: #f2f2f4;
            --dsw-specific-bubble-highlight: #e7e7eb;
            --dsw-specific-sidebar-nav-item-active-accent: #ededf0;
            --dsw-specific-sidebar-right-flash: #52525b;
            --dsw-alias-label-deep-diving: #52525b;
            --dsw-alias-label-deep-diving-shimmer: #a1a1aa;
            --dsw-alias-label-primary-bluish: #3f3f46;
            --dsw-alias-link: #27272a;
            --dsw-alias-toast-action: #d4d4d8;
            --dsw-alias-trajectory-accent: #52525b;
            --dsw-alias-bg-document-selection: rgba(24, 24, 27, 0.16);
            background-color: var(--wt-canvas) !important;
          }

          body[data-workthink-shell][data-ds-dark-theme] {
            --wt-canvas: #0c0c0d;
            --wt-island: #161618;
            --wt-border: rgba(255, 255, 255, 0.085);
            --wt-divider: rgba(255, 255, 255, 0.065);
            --wt-island-shadow: 0 1px 2px rgba(0, 0, 0, 0.32);
            --wt-glass-bg: rgba(28, 28, 31, 0.64);
            --wt-glass-blur: blur(22px) saturate(150%);
            --wt-glass-border: rgba(255, 255, 255, 0.13);
            --wt-glass-border-focus: rgba(255, 255, 255, 0.24);
            --wt-glass-edge: inset 0 1px 0 rgba(255, 255, 255, 0.1);
            --wt-glass-shadow:
              0 2px 8px rgba(0, 0, 0, 0.35),
              0 14px 36px -8px rgba(0, 0, 0, 0.58);
            --dsw-alias-bg-base: var(--wt-island);
            --dsw-specific-sidebar-fill: var(--wt-island);
            /* Monochrome grayscale hierarchy replacing DSH brand blue (dark) */
            --dsw-alias-state-business-primary: #e4e4e7;
            --dsw-alias-state-business-tertiary: #2a2a2e;
            --dsw-alias-brand-primary-new-colorprimary-new-color: #e4e4e7;
            --dsw-alias-button-info-fill: #f4f4f5;
            --dsw-alias-button-info-hover: #dcdce0;
            --dsw-specific-bubble: #26262a;
            --dsw-specific-bubble-highlight: #323238;
            --dsw-specific-sidebar-nav-item-active-accent: #2a2a2e;
            --dsw-specific-sidebar-right-flash: #a1a1aa;
            --dsw-alias-label-deep-diving: #a1a1aa;
            --dsw-alias-label-deep-diving-shimmer: #f4f4f5;
            --dsw-alias-label-primary-bluish: #d4d4d8;
            --dsw-alias-link: #e4e4e7;
            --dsw-alias-toast-action: #f4f4f5;
            --dsw-alias-trajectory-accent: #a1a1aa;
            --dsw-alias-bg-document-selection: rgba(244, 244, 245, 0.22);
            background-color: var(--wt-canvas) !important;
          }

          /* Invert send/stop icon inside the light porcelain button in dark mode
             without altering --dsw-alias-label-on-color used by red error badges. */
          body[data-workthink-shell][data-ds-dark-theme] [data-wt-part~="composer-primary"] {
            color: #111113;
          }

          /* Keep inline markdown links clearly recognizable without blue hue. */
          body[data-workthink-shell] [data-chat-flow] a[href] {
            text-decoration: underline;
            text-decoration-color: color-mix(in srgb, currentColor 34%, transparent);
            text-underline-offset: 3px;
          }
          body[data-workthink-shell] [data-chat-flow] a[href]:hover {
            text-decoration-color: currentColor;
          }

          /* ---- 1. Floating Islands Shell ---- */
          body[data-workthink-shell] [data-wt-part~="frame"] {
            background: var(--wt-canvas);
            padding: var(--wt-gap);
            gap: 0 var(--wt-gap);
          }

          /* Absorb dead grid gap when the right column or drawer sidebar track is 0px. */
          body[data-workthink-shell] [data-wt-part~="frame"][data-rightbar-collapsed] [data-wt-part~="center-col"] {
            margin-right: calc(-1 * var(--wt-gap));
          }
          body[data-workthink-shell] [data-wt-part~="frame"][data-sidebar-drawer] [data-wt-part~="center-col"] {
            margin-left: calc(-1 * var(--wt-gap));
          }

          /* Left Sidebar: 46px icon rail on outer canvas + separate rounded Session/Workspace Island. */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-col"] {
            box-sizing: border-box;
            background: transparent;
            border: 0;
            border-radius: 0;
            box-shadow: none;
            overflow: hidden;
          }
          body[data-workthink-shell] [data-wt-part~="sidebar-root"] {
            background: transparent;
          }
          body[data-workthink-shell] [data-wt-part~="sidebar-scroll-fade"] {
            background: linear-gradient(to bottom, transparent, var(--wt-island));
          }

          /* Desktop expanded split: Col 1 = 46px rail (toggle, sparkle new-chat, panels;
             bottom: skills/files, more/settings); Col 2 = independent rounded island
             (Mark + WorkThink wordmark + workspaces/sessions + optional settings notices). */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) {
            display: grid;
            grid-template-columns: var(--wt-rail) minmax(0, 1fr);
            grid-template-rows: 48px 42px minmax(0, 1fr) auto auto;
            column-gap: var(--wt-gap);
            padding: 0;
            position: relative;
            isolation: isolate;
            overflow: hidden;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"])::after {
            content: '';
            position: absolute;
            z-index: -1;
            inset: 0 0 0 calc(var(--wt-rail) + var(--wt-gap));
            background: var(--wt-island);
            border: 1px solid var(--wt-border);
            border-radius: var(--wt-radius);
            box-shadow: var(--wt-island-shadow);
            pointer-events: none;
          }
          /* Only flatten stateless wrappers; keep scroll-region (container-type: size) and
             scroll-area (scrollHandoff viewport ref) as real boxes for drag auto-scroll. */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) :is(
            [data-wt-part~="logo-row"],
            [data-wt-part~="foot-area"],
            [data-wt-part~="settings-area"],
            [data-wt-part~="settings-area"] > [data-slot="sidebar.settings"]
          ) {
            display: contents;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="scroll-region"] {
            grid-area: 2 / 1 / 6 / 3;
            z-index: 1;
            margin-top: 0;
            display: flex;
            flex-direction: column;
            min-height: 0;
            position: relative;
            container-type: size;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="scroll-area"] {
            display: grid;
            grid-template-columns: var(--wt-rail) minmax(0, 1fr);
            grid-template-rows: 42px minmax(0, 1fr);
            column-gap: var(--wt-gap);
            align-content: stretch;
            margin: 0;
            padding: 0;
            flex: 1;
            min-height: 0;
            width: 100%;
            height: 100%;
            overflow: hidden;
            container-type: normal;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="scroll-area"]::before,
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="scroll-area"]::after {
            content: none;
            display: none;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="sidebar-scroll-fade"] {
            display: none;
          }

          /* Rail top: collapse toggle + custom sparkle new-chat button */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="sidebar-toggle"] {
            grid-area: 1 / 1;
            place-self: center;
            width: 36px;
            height: 36px;
            border-radius: 10px;
            margin-top: 4px;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="new-session-row"] {
            grid-area: 2 / 1;
            z-index: 2;
            align-self: center;
            margin: 2px 0 4px;
            justify-content: center;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="new-session"] {
            flex: none;
            width: 36px;
            height: 36px;
            padding: 0;
            border-radius: 10px;
            border: 1px solid var(--wt-border);
            background: var(--wt-island);
            box-shadow: var(--wt-island-shadow);
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="new-session"]:hover {
            background: var(--dsw-alias-button-floating-hover);
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="new-session-content"] {
            width: auto;
            gap: 0;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) :is(
            [data-wt-part~="new-session-label"],
            [data-wt-part~="new-session-shortcut"],
            [data-wt-part~="panel-title"]
          ) {
            position: absolute;
            width: 1px;
            height: 1px;
            padding: 0;
            margin: -1px;
            clip: rect(0 0 0 0);
            clip-path: inset(50%);
            overflow: hidden;
            white-space: nowrap;
            border: 0;
          }

          /* Rail navigation panels (自动化任务 / 应用) inside scroll-area Col 1 */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="panel-list"] {
            grid-area: 2 / 1;
            align-self: start;
            display: flex;
            flex-direction: column;
            align-items: center;
            width: 100%;
            max-height: 100%;
            overflow-y: auto;
            scrollbar-width: none;
            gap: 4px;
            margin: 4px 0 0;
            padding: 0 0 132px;
            box-sizing: border-box;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="panel-list"]::-webkit-scrollbar {
            display: none;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="panel-entry"] {
            display: grid;
            place-items: center;
            width: 36px;
            height: 36px;
            margin: 0;
            padding: 0;
            border: 0;
            border-radius: 10px;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="panel-entry-active"] {
            background: var(--dsw-alias-interactive-bg-hover);
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="panel-row"] {
            display: grid !important;
            place-items: center !important;
            width: 36px !important;
            height: 36px !important;
            min-height: 36px !important;
            margin: 0 !important;
            padding: 0 !important;
            border: 0 !important;
            border-radius: 10px;
            gap: 0 !important;
            color: var(--dsw-alias-label-secondary);
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) :is(
            [data-wt-part~="panel-row"]:hover,
            [data-wt-part~="panel-entry-active"] [data-wt-part~="panel-row"],
            [data-wt-part~="panel-row"][aria-current="page"]
          ) {
            color: var(--dsw-alias-label-primary);
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) :is(
            [data-wt-part~="panel-trailing"],
            [data-wt-part~="panel-unpin"]
          ) {
            display: none;
          }

          /* Rail bottom managed tools (技能库 / 文件记录 on 3090), matching collapsed rail */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="footer-actions"] {
            grid-area: 4 / 1;
            z-index: 2;
            align-self: end;
            display: flex;
            flex-direction: column;
            align-items: center;
            width: 100%;
            padding: 0 0 6px;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="footer-actions"]:empty {
            display: none;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="footer-actions"] > [data-slot="sidebar.footer.action"] > div {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 4px;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="footer-actions"] > [data-slot="sidebar.footer.action"] > div::after {
            content: '';
            width: 20px;
            height: 1px;
            background: var(--wt-border);
            margin-top: 2px;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"] [data-workthink-account] {
            width: 36px;
            height: 36px;
            min-height: 36px;
            padding: 0;
            justify-content: center;
            gap: 0;
            font-size: 0;
            line-height: 0;
            border-radius: 10px;
            color: var(--dsw-alias-label-secondary);
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"] [data-workthink-account]:hover {
            color: var(--dsw-alias-label-primary);
            background: var(--dsw-alias-interactive-bg-hover);
          }

          /* Rail bottom: settings / more trigger isolated from Col 2 noticeRow */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="settings-notice-row"] {
            grid-area: 5 / 2;
            align-self: end;
            z-index: 3;
            padding: 0 8px;
            min-width: 0;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="settings-trigger-row"] {
            grid-area: 5 / 1;
            z-index: 2;
            align-self: end;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 4px;
            width: 100%;
            margin: 0;
            padding-bottom: 8px;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="settings-trigger-row"] [data-wt-part~="settings-trigger"] {
            width: 36px !important;
            height: 36px !important;
            min-width: 36px !important;
            flex: none !important;
            margin: 0 !important;
            padding: 0 !important;
            border: 0 !important;
            border-radius: 10px !important;
            justify-content: center !important;
            gap: 0 !important;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="settings-trigger-row"] [data-wt-part~="settings-trigger-label"] {
            position: absolute;
            width: 1px;
            height: 1px;
            clip: rect(0 0 0 0);
            clip-path: inset(50%);
            overflow: hidden;
            white-space: nowrap;
          }

          /* Workspace / Session Island (Col 2): full WorkThink brand mark + cursive wordmark + sessions tree */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="sidebar-brand"] {
            grid-area: 1 / 2;
            height: 48px;
            padding: 6px 14px 0;
            align-items: center;
            justify-content: flex-start;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"]:not([data-wt-part~="sidebar-collapsed"]) [data-wt-part~="region-area"] {
            grid-area: 1 / 2 / 3 / 3;
            min-height: 0;
            height: 100%;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            padding: 0 8px;
            box-sizing: border-box;
          }

          /* Desktop collapsed rail sits directly on outer canvas matching expanded rail */
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"][data-wt-part~="sidebar-collapsed"] {
            padding: 8px 5px 8px;
            align-items: center;
          }
          body[data-workthink-shell] [data-wt-part~="frame"]:not([data-sidebar-drawer]) [data-wt-part~="sidebar-root"][data-wt-part~="sidebar-collapsed"] [data-wt-part~="footer-actions"] > [data-slot="sidebar.footer.action"] > div {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 4px;
            margin-bottom: 4px;
          }

          /* Narrow / mobile floating drawer. */
          body[data-workthink-shell] [data-wt-part~="frame"][data-sidebar-drawer] [data-wt-part~="sidebar-col"] {
            inset: var(--wt-gap) auto var(--wt-gap) var(--wt-gap);
            background: var(--wt-island);
            border: 1px solid var(--wt-border);
            border-radius: var(--wt-radius);
            box-shadow: 0 12px 36px rgba(0, 0, 0, 0.18);
            overflow: hidden;
          }
          body[data-workthink-shell] [data-wt-part~="frame"][data-sidebar-drawer][data-sidebar-collapsed] [data-wt-part~="sidebar-col"] {
            transform: translateX(calc(-100% - var(--wt-gap) - 4px));
          }
          body[data-workthink-shell] [data-wt-part~="frame"][data-sidebar-drawer] [data-shell-leading] {
            top: calc(11px + var(--wt-gap));
            left: calc(12px + var(--wt-gap));
          }
          body[data-workthink-shell] [data-sidebar-mask] {
            backdrop-filter: blur(4px);
          }

          /* Center Conversation Island. */
          body[data-workthink-shell] [data-wt-part~="center-col"] {
            box-sizing: border-box;
            background: var(--wt-island);
            border: 1px solid var(--wt-border);
            border-radius: var(--wt-radius);
            box-shadow: var(--wt-island-shadow);
            overflow: hidden;
            margin-bottom: calc(var(--dsh-sidebar-height, 0px) + min(var(--dsh-sidebar-height, 0px), var(--wt-gap)));
          }
          body[data-workthink-shell] [data-wt-part~="main-panel"],
          body[data-workthink-shell] [data-phase] {
            background: transparent;
          }
          body[data-workthink-shell] [data-wt-part~="conversation-header"] {
            border-bottom-color: var(--wt-divider);
          }
          body[data-workthink-shell] [data-wt-part~="conversation-header-blank"] {
            border-bottom-color: transparent;
          }
          body[data-workthink-shell] [data-conversation-scroll] {
            margin-right: 0;
          }

          /* Right Workbench Island (Files / Word Editor / Browser). */
          body[data-workthink-shell] [data-rightbar-col] {
            background: transparent;
          }
          body[data-workthink-shell] [data-sidebar-right-panel][data-sidebar-right-open]:not([data-sidebar-right-panel="fullscreen"]) {
            box-sizing: border-box;
            width: 100% !important;
            max-width: 100% !important;
            min-width: 0;
            background: var(--wt-island);
            border: 1px solid var(--wt-border);
            border-radius: var(--wt-radius);
            box-shadow: var(--wt-island-shadow);
            overflow: clip;
          }
          body[data-workthink-shell] [data-sidebar-right-panel][data-sidebar-right-panel="fullscreen"][data-sidebar-right-open] {
            position: fixed;
            inset: var(--wt-gap);
            width: auto !important;
            height: auto !important;
            max-width: none !important;
            max-height: none !important;
            background: var(--wt-island);
            border: 1px solid var(--wt-border);
            border-radius: var(--wt-radius);
            overflow: clip;
            z-index: 78;
          }

          /* Keep column resize handles centered on the exact 5px island gutters.
             Upstream .handle uses grid-area: 1/1/2/-1, so left:0 starts at padding-left (+5px);
             --wt-handle-offset live-compensates when track 3 clamps on tighter viewports. */
          body[data-workthink-shell] [data-side="sidebar"] {
            width: 10px;
            margin-left: calc(-5px + 0.5 * var(--wt-gap));
          }
          body[data-workthink-shell] [data-side="rightbar"] {
            width: 10px;
            margin-left: calc(-5px + var(--wt-handle-offset, calc(-2.5 * var(--wt-gap))));
          }

          /* Better Sidebar bottom dock island alignment (without body:has() invalidation). */
          body[data-workthink-shell] #root [data-dsh-center-col] {
            margin-bottom: 0;
          }
          body[data-workthink-shell] [data-dsh-bottom-panel] {
            box-sizing: border-box;
            margin: 0;
            bottom: var(--wt-gap);
            background: var(--wt-island);
            border: 1px solid var(--wt-border);
            border-radius: var(--wt-radius);
            box-shadow: var(--wt-island-shadow);
          }

          /* ---- 2. Floating Frosted Glass Bottom Bar ---- */
          body[data-workthink-shell] [data-phase="active"] [data-composer-seat],
          body[data-workthink-shell] [data-content-phase="active"] [data-composer-seat] {
            background: none !important;
            padding-bottom: 6px;
          }

          /* Soft full-width feather only across the narrow strip below the
             floating glass card so scrolling text dissolves cleanly behind
             the compact status dock without obscuring the card's frost. */
          body[data-workthink-shell] [data-phase="active"] [data-composer-seat]::after,
          body[data-workthink-shell] [data-content-phase="active"] [data-composer-seat]::after {
            content: '';
            position: absolute;
            left: 0;
            right: 0;
            bottom: 0;
            height: 44px;
            z-index: 0;
            pointer-events: none;
            background: linear-gradient(
              180deg,
              transparent 0%,
              color-mix(in srgb, var(--wt-island) 82%, transparent) 38%,
              var(--wt-island) 92%
            );
            -webkit-backdrop-filter: blur(10px);
            backdrop-filter: blur(10px);
            -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 36%);
            mask-image: linear-gradient(180deg, transparent 0%, #000 36%);
          }

          body[data-workthink-shell] [data-composer-card],
          body[data-workthink-shell] [data-composer-card]::after {
            border-radius: var(--wt-composer-radius);
          }

          body[data-workthink-shell] [data-composer-card] {
            position: relative;
            z-index: 8;
            isolation: isolate;
            background: none !important;
            border: 1px solid var(--wt-glass-border);
            box-shadow: var(--wt-glass-shadow);
            transition: border-color 140ms ease, box-shadow 140ms ease;
          }

          body[data-workthink-shell] [data-composer-card]:focus-within {
            border-color: var(--wt-glass-border-focus);
          }

          /* Put backdrop-filter on ::before rather than the card itself so popup
             menus and slash/mention overlays anchored inside the card keep
             their own blur cleanly (avoiding an ancestor backdrop root). */
          body[data-workthink-shell] [data-composer-card]::before {
            content: '';
            position: absolute;
            inset: 0;
            z-index: -1;
            border-radius: inherit;
            background: var(--wt-glass-bg);
            box-shadow: var(--wt-glass-edge);
            -webkit-backdrop-filter: var(--wt-glass-blur);
            backdrop-filter: var(--wt-glass-blur);
            pointer-events: none;
          }

          /* Keep compact usage/status dock above the bottom feather strip. */
          body[data-workthink-shell] [data-phase="active"] [data-composer-dock],
          body[data-workthink-shell] [data-content-phase="active"] [data-composer-dock] {
            position: relative;
            z-index: 9;
          }

          @media (prefers-reduced-transparency: reduce) {
            body[data-workthink-shell] {
              --wt-glass-bg: var(--wt-island);
              --wt-glass-blur: none;
            }
          }
          @media (prefers-reduced-motion: reduce) {
            body[data-workthink-shell] [data-composer-card] {
              transition: none;
            }
          }
        `,
      },
    },
  }),
})
