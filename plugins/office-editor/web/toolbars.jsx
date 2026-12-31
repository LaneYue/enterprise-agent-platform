import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  EditorToolbar as WordBar, ToolbarCommand as WordCommand, ToolbarCommandButton as WordButton,
  DocxCommandProvider, useDocxCommands, useDocxCommandState,
} from '@betteroffice/docx-react'
import {
  EditorToolbar as SheetBar, ToolbarCommand as SheetCommand, useXlsxCommandState,
} from '@betteroffice/xlsx-react'
import { zhCN } from '@betteroffice/docx-i18n'

function Popup({ label, trigger, className, children, hidden }) {
  const [open, setOpen] = useState(false)
  const root = useRef()
  const button = useRef()
  useEffect(() => {
    if (!open) return
    // Pickers render in portals. Let their click finish before closing the parent.
    function outside(e) { if (!root.current?.contains(e.target)) setOpen(false) }
    function escape(e) {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      setOpen(false)
      button.current?.focus({ preventScroll: true })
    }
    document.addEventListener('click', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('click', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return <div className={'wo-popup ' + className} ref={root}>
    <button ref={button} type="button" className="wo-trigger" hidden={hidden}
      aria-label={label} title={label} aria-expanded={open && !hidden}
      onMouseDown={e => e.preventDefault()} onClick={() => setOpen(!open)}>{trigger}</button>
    <div className="wo-popup-panel" role="group" aria-label={label} aria-hidden={!open || hidden}>
      {children(() => setOpen(false))}
    </div>
  </div>
}

const layouts = [
  ['compact', '简约工具栏', 'compact'],
  ['full', '专业工具栏', 'full'],
  ['hidden', '隐藏工具栏', 'hide'],
]

function Switcher({ layout, change, glyph }) {
  return <Popup className="wo-switcher" label="工具栏切换" trigger={glyph('down')}>
    {close => layouts.map(([key, label, icon]) =>
      <button key={key} type="button" aria-label={label} aria-pressed={layout === key}
        onMouseDown={e => e.preventDefault()} onClick={() => { close(); change(key) }}>
        {glyph('saved')}{glyph(icon)}{label}
        {key === 'hidden' && <kbd aria-hidden="true">Ctrl+F1</kbd>}
      </button>)}
  </Popup>
}

// Measure the actual controls, including contextual ones. The second row floats over the paper.
function CompactCommands({ children, glyph }) {
  const root = useRef()
  const controls = React.Children.toArray(children)
  const [cut, setCut] = useState(controls.length)
  useLayoutEffect(() => {
    const row = root.current
    const items = row.querySelectorAll('.wo-unit')
    function fit() {
      if (!row.clientWidth) return
      const widths = Array.from(items, item => item.offsetWidth)
      let available = row.clientWidth
      if (widths.reduce((sum, w) => sum + w, 0) > available) available -= 32
      const end = widths.findIndex(w => (available -= w) < 0)
      setCut(end < 0 ? widths.length : end)
    }
    const observer = new ResizeObserver(fit)
    observer.observe(row)
    for (const item of items) observer.observe(item)
    fit()
    return () => observer.disconnect()
  }, [children, cut])
  const units = controls.map(control => <span className="wo-unit" key={control.key}>{control}</span>)
  return <div className="wo-fit" ref={root} role="toolbar" aria-label="简约工具栏">
    {units.slice(0,cut)}
    <Popup label="更多功能" className="wo-overflow" trigger={glyph('more')} hidden={cut >= units.length}>
      {() => units.slice(cut)}
    </Popup>
  </div>
}

// The native File menu has no save visibility prop. Scope the override to this menu only.
const savedByHost = { enabled: false, disabledReason: { code: 'host-disabled', message: '使用底栏保存' } }

function WordMenus() {
  const commands = useDocxCommands()
  const menus = React.useMemo(() => ({
    ...commands,
    getState: (id, args) => id === 'save' ? savedByHost : commands.getState(id, args),
  }), [commands])
  return <DocxCommandProvider commands={menus}><WordBar.MenuBar/></DocxCommandProvider>
}

function WordTools({ layout, change, glyph }) {
  const table = useDocxCommandState('tableAction')
  const wrap = useDocxCommandState('imageWrap')
  const image = useDocxCommandState('imageProperties')
  const compact = layout === 'compact'
  const CommandRow = compact ? CompactCommands : WordBar.Toolbar
  const review = <><WordCommand id="commentsSidebar"/><WordCommand id="editingMode"/></>
  const switcher = <Switcher layout={layout} change={change} glyph={glyph}/>
  return <WordBar>
    {!compact && <div className="wo-word-menus">
      <WordMenus/><span className="wo-space"/>{review}{switcher}
    </div>}
    <div className="wo-rail">
      {compact && <Popup className="wo-menus" label="菜单" trigger={<>{glyph('menu')}<span>菜单</span>{glyph('down')}</>}>
        {() => <WordMenus/>}
      </Popup>}
      <CommandRow glyph={glyph}>
        <WordCommand id="undo"/><WordCommand id="redo"/><WordCommand id="clearFormatting"/>
        {compact && <WordBar.InsertMenu/>}
        {table.value != null && <WordCommand id="tableAction"/>}
        {(wrap.value != null || image.enabled) && [
          <WordCommand key="wrap" id="imageWrap"/>,<WordCommand key="rotate" id="imageTransform"/>,<WordCommand key="image" id="imageProperties"/>
        ]}
        <WordCommand id="paragraphStyle" className="wo-style"/><WordCommand id="fontFamily"/><WordCommand id="fontSize"/>
        <WordCommand id="bold"/><WordCommand id="italic"/><WordCommand id="underline"/>
        <WordCommand id="strikethrough"/><WordCommand id="highlightColor"/><WordCommand id="textColor"/>
        <WordCommand id="insertLink"/><WordCommand id="superscript"/><WordCommand id="subscript"/>
        <WordCommand id="alignment"/><WordCommand id="bulletList"/><WordCommand id="numberedList"/>
        <WordCommand id="outdent"/><WordCommand id="indent"/><WordCommand id="lineSpacing"/>
        <WordCommand id="paste"/>
        {compact && review}
      </CommandRow>
      {compact && <><WordButton id="find" label="查找">{glyph('find')}</WordButton>{switcher}</>}
    </div>
  </WordBar>
}

function SheetTools({ layout, change, glyph }) {
  const search = useXlsxCommandState('searchMenus')
  const file = [
    <SheetCommand key="undo" id="undo"/>,<SheetCommand key="redo" id="redo"/>,
    <SheetCommand key="png" id="exportPng"/>,<SheetCommand key="print" id="print"/>,
    <SheetCommand key="paint" id="paintFormat"/>,
    <SheetCommand key="currency" id="numberFormat" args={{ value:'currency' }}/>,
    <SheetCommand key="percent" id="numberFormat" args={{ value:'percent' }}/>,
    <SheetCommand key="less" id="decimalPlaces" args={{ direction:'decrease' }}/>,
    <SheetCommand key="more" id="decimalPlaces" args={{ direction:'increase' }}/>,
    <SheetCommand key="number" id="numberFormat"/>,
  ]
  const compact = layout === 'compact'
  const Row = compact ? CompactCommands : SheetBar.Toolbar
  return <SheetBar mode="commands">
    <div className="wo-rail">
      <Row glyph={glyph}>
        {file}
        {compact && sheetFormat}
      </Row>
      {search.disabledReason?.code !== 'unsupported-command' && <SheetCommand id="searchMenus"/>}
      <Switcher layout={layout} change={change} glyph={glyph}/>
    </div>
    {!compact && <SheetBar.Toolbar>{sheetFormat}</SheetBar.Toolbar>}
    <div className="wo-formula"><SheetBar.FormulaBar/></div>
  </SheetBar>
}

const sheetFormat = [
  <SheetCommand key="font" id="fontFamily"/>,
  <SheetCommand key="smaller" id="fontSizeStep" args={{ direction:'decrease' }}/>,
  <SheetCommand key="size" id="fontSize"/>,
  <SheetCommand key="larger" id="fontSizeStep" args={{ direction:'increase' }}/>,
  ...['bold','italic','strikethrough','textColor','fillColor','borderPreset','merge',
      'horizontalAlignment','verticalAlignment','textWrapping'].map(id => <SheetCommand key={id} id={id}/>),
]

export function EditorTools({ word, ...props }) {
  return word ? <WordTools {...props}/> : <SheetTools {...props}/>
}

function SelectionActions({ start, glyph }) {
  const size = useDocxCommandState('fontSize').value ?? 11
  return <div className="wo-selection" role="toolbar" aria-label="选区工具栏"
    onMouseDown={e => { if (e.target.closest('button')) e.preventDefault() }}>
    <button className="wo-ai" type="button" onClick={start}>{glyph('edit')}AI 编辑</button>
    <span className="wo-rule"/>
    <WordButton id="fontSize" args={{points:Math.min(size+1,400)}} label="增大字号">A⁺</WordButton>
    <WordButton id="fontSize" args={{points:Math.max(size-1,1)}} label="减小字号">A⁻</WordButton>
    <WordCommand id="bold"/><WordCommand id="italic"/><WordCommand id="underline"/>
    <WordCommand id="strikethrough"/><WordCommand id="highlightColor"/><WordCommand id="textColor"/>
  </div>
}

export function SelectionTools({ api, colorMode, start, glyph }) {
  return <DocxCommandProvider commands={api.commands}>
    <WordBar i18n={zhCN} colorMode={colorMode}><SelectionActions start={start} glyph={glyph}/></WordBar>
  </DocxCommandProvider>
}
