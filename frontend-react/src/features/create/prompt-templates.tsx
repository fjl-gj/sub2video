import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Clapperboard } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import './prompt-templates.css'

type TemplateInput = 'text' | 'first_last' | 'multi_image'
type Category = '全部' | '商业' | '风景' | '人物' | '转场'
type Scene = 'product' | 'city' | 'coast' | 'portrait' | 'transition' | 'reference'
type PromptTemplate = {
  id: Scene
  title: string
  subtitle: string
  category: Exclude<Category, '全部'>
  inputType: TemplateInput
  prompt: string
  materials: string
}

const templates: PromptTemplate[] = [
  {
    id: 'product',
    title: '瓶身光影',
    subtitle: '用光线，拍出产品的质感',
    category: '商业',
    inputType: 'text',
    prompt: '一只无品牌的透明香水瓶放在浅米色石台上，背景干净，午后阳光从左侧照入。镜头缓慢推近，玻璃折射出细腻光斑，瓶身轮廓清晰，阴影柔和。保持产品形状稳定，克制的商业广告质感，画面内不出现文字或标志。',
    materials: '无需参考图。',
  },
  {
    id: 'city',
    title: '雨夜街角',
    subtitle: '一个有氛围的城市长镜头',
    category: '风景',
    inputType: 'text',
    prompt: '雨后的城市街角，路面映着温暖的橱窗灯光，远处有少量行人缓缓经过。镜头以平稳的低机位向前推进，前景水洼逐渐掠过，空间层次自然变化。写实电影摄影，细微雨丝与湿润空气，不切镜头，画面内不出现字幕。',
    materials: '无需参考图。',
  },
  {
    id: 'coast',
    title: '海岸晨光',
    subtitle: '让风景自己讲故事',
    category: '风景',
    inputType: 'text',
    prompt: '清晨的海岸，薄雾浮在远处海面，第一束阳光轻轻照亮岩石和浅滩。镜头从近处岩石缓慢抬升，露出开阔海湾，浪花有节奏地拍岸。自然纪录片质感，色彩柔和真实，运镜连贯，保持地形稳定，不出现文字。',
    materials: '无需参考图。',
  },
  {
    id: 'portrait',
    title: '人物的一瞬',
    subtitle: '用一个小动作建立情绪',
    category: '人物',
    inputType: 'text',
    prompt: '一位成年女性坐在靠窗的木桌旁，听见窗外的声音后轻轻抬头，露出自然的微笑。柔和侧光照亮脸部，背景安静虚化，镜头缓慢靠近至中近景。动作细腻、表情连贯、人物五官保持稳定，写实电影质感，不出现字幕。',
    materials: '无需参考图。',
  },
  {
    id: 'transition',
    title: '首尾之间',
    subtitle: '从两张画面，连接一个过程',
    category: '转场',
    inputType: 'first_last',
    prompt: '以提供的首帧为起点、尾帧为终点，保持主体身份、场景空间与画面风格一致。镜头以平稳、自然的运动连接两个画面，主体动作循序展开，光线与透视连续变化。避免突兀跳切、主体变形和无关物体，画面内不增加文字。',
    materials: '需要自行提供首帧和尾帧各一张图片。尽量保持主体、场景和画幅一致。',
  },
  {
    id: 'reference',
    title: '多图同一人',
    subtitle: '把参考形象带入新的镜头',
    category: '人物',
    inputType: 'multi_image',
    prompt: '参考所提供图片中的同一位成年人物，保持五官特征、发型与服装风格一致。人物在安静的街道上自然向前走，随后轻轻转头看向镜头，微风带动衣角。中景跟拍，动作连贯，柔和自然光，不混合成新的面孔，不出现文字。',
    materials: '至少需要一张参考图，可添加同一人物的不同角度。仅使用有权使用的人物素材。',
  },
]

const categories: Category[] = ['全部', '商业', '风景', '人物', '转场']
const inputLabels: Record<TemplateInput, string> = {
  text: '文生视频',
  first_last: '首尾帧',
  multi_image: '多图参考',
}

function TemplateArt({ scene, cover = false }: { scene: Scene; cover?: boolean }) {
  return (
    <svg viewBox="0 0 360 180" preserveAspectRatio={cover ? 'xMidYMid slice' : 'xMidYMid meet'} className="prompt-template-art" aria-hidden="true" focusable="false">
      <rect width="360" height="180" className="template-art-canvas" />
      {scene === 'product' && <>
        <path d="M232 0H360V180H124Z" className="template-art-light" />
        <ellipse cx="188" cy="154" rx="76" ry="12" className="template-art-shadow" />
        <path d="M111 139H260V180H111Z" className="template-art-surface" />
        <rect x="155" y="61" width="67" height="80" rx="11" className="template-art-glass" />
        <rect x="169" y="41" width="39" height="23" rx="3" className="template-art-ink" />
        <rect x="166" y="86" width="45" height="28" rx="2" className="template-art-paper" />
        <path d="M173 94H204M178 102H198M163 70V126" className="template-art-line" />
      </>}
      {scene === 'city' && <>
        <path d="M0 21H88V138H0ZM105 0H173V133H105ZM251 35H360V142H251Z" className="template-art-surface" />
        <path d="M21 51H58V75H21ZM121 23H151V45H121ZM121 61H151V83H121ZM278 57H312V89H278Z" className="template-art-window" />
        <path d="M177 141L228 77H251V141M0 148H360M139 180L208 112M284 180L235 112" className="template-art-line" />
        <path d="M27 169L116 158M230 159L317 170M38 12L28 34M212 15L202 37M310 8L300 30" className="template-art-line template-art-soft" />
        <circle cx="221" cy="112" r="5" className="template-art-ink" />
        <path d="M215 119H227L229 140H213Z" className="template-art-ink" />
      </>}
      {scene === 'coast' && <>
        <circle cx="261" cy="52" r="25" className="template-art-window" />
        <path d="M0 99C66 87 95 104 156 95S262 90 360 97V180H0Z" className="template-art-water" />
        <path d="M0 111L48 99L97 118L125 153L178 180H0Z" className="template-art-stone" />
        <path d="M48 122L81 145L112 151M157 116C209 107 253 122 321 112M191 139C236 128 293 146 360 132M234 162C280 153 315 165 360 155" className="template-art-line" />
        <path d="M79 59L89 55L99 59M132 42L140 39L148 42" className="template-art-line template-art-soft" />
      </>}
      {scene === 'portrait' && <>
        <path d="M224 0H360V180H224Z" className="template-art-light" />
        <path d="M251 0V125M301 0V125M224 59H360" className="template-art-line" />
        <path d="M0 146H360V180H0Z" className="template-art-surface" />
        <path d="M106 153C108 119 121 105 146 104C176 104 191 125 195 153Z" className="template-art-ink" />
        <ellipse cx="148" cy="78" rx="24" ry="30" className="template-art-stone" />
        <path d="M123 83C112 46 137 34 157 43C179 49 181 67 175 89L169 65C153 70 144 58 134 64L128 89Z" className="template-art-ink" />
        <path d="M152 80L158 88L151 90M146 101C151 104 157 103 161 99M183 139L229 147" className="template-art-line" />
        <path d="M232 128H258V147H232ZM258 132C272 129 272 143 258 142" className="template-art-glass" />
      </>}
      {scene === 'transition' && <>
        <rect x="30" y="32" width="123" height="115" rx="9" className="template-art-paper" />
        <rect x="207" y="32" width="123" height="115" rx="9" className="template-art-stone" />
        <circle cx="113" cy="65" r="16" className="template-art-window" />
        <path d="M30 124L67 81L106 120L127 101L153 131V147H30Z" className="template-art-surface" />
        <path d="M207 124L244 81L283 120L304 101L330 131V147H207Z" className="template-art-ink" />
        <path d="M292 50A18 18 0 1 0 313 73A20 20 0 0 1 292 50Z" className="template-art-paper" />
        <path d="M166 89H193M185 81L194 89L185 97" className="template-art-line" />
      </>}
      {scene === 'reference' && <>
        <rect x="36" y="37" width="83" height="110" rx="8" transform="rotate(-8 77 92)" className="template-art-paper" />
        <rect x="241" y="37" width="83" height="110" rx="8" transform="rotate(8 282 92)" className="template-art-paper" />
        <rect x="125" y="23" width="110" height="137" rx="9" className="template-art-glass" />
        <circle cx="180" cy="70" r="22" className="template-art-stone" />
        <path d="M142 141C143 107 155 97 180 97C205 97 218 111 218 141Z" className="template-art-ink" />
        <circle cx="77" cy="78" r="16" className="template-art-stone" />
        <path d="M53 130C51 105 60 97 77 97C93 97 103 109 104 130Z" className="template-art-surface" />
        <circle cx="283" cy="78" r="16" className="template-art-stone" />
        <path d="M258 130C258 105 268 97 283 97C300 97 308 110 307 130Z" className="template-art-surface" />
      </>}
    </svg>
  )
}

export function PromptTemplates({ disabled, onApply }: {
  disabled: boolean
  onApply: (inputType: TemplateInput, prompt: string) => void
}) {
  const [category, setCategory] = useState<Category>('全部')
  const [selected, setSelected] = useState<PromptTemplate | null>(null)
  const [error, setError] = useState('')
  const [railEdges, setRailEdges] = useState({ start: true, end: false })
  const applied = useRef(false)
  const selectedTrigger = useRef<HTMLButtonElement | null>(null)
  const rail = useRef<HTMLDivElement>(null)
  const shown = templates.filter(template => category === '全部' || template.category === category)

  useEffect(() => {
    const element = rail.current
    if (!element) return
    const updateEdges = () => {
      const start = element.scrollLeft <= 2
      const end = element.scrollWidth - element.clientWidth - element.scrollLeft <= 2
      setRailEdges(current => current.start === start && current.end === end ? current : { start, end })
    }
    const frame = requestAnimationFrame(updateEdges)
    const observer = new ResizeObserver(updateEdges)
    observer.observe(element)
    element.addEventListener('scroll', updateEdges, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      element.removeEventListener('scroll', updateEdges)
    }
  }, [category])

  function scrollTemplates(direction: -1 | 1) {
    const element = rail.current
    if (!element) return
    element.scrollBy({
      left: direction * element.clientWidth * .85,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
  }

  function selectCategory(value: Category) {
    setCategory(value)
  }

  function revealFocusedTemplate(card: HTMLButtonElement) {
    const element = rail.current
    if (!element) return
    const bounds = element.getBoundingClientRect()
    const box = card.getBoundingClientRect()
    const style = getComputedStyle(element)
    const start = bounds.left + element.clientLeft + parseFloat(style.paddingLeft)
    const end = bounds.left + element.clientLeft + element.clientWidth - parseFloat(style.paddingRight)
    const delta = box.left < start ? box.left - start : box.right > end ? box.right - end : 0
    if (delta) element.scrollBy({ left: delta, behavior: 'instant' })
  }

  function apply() {
    if (!selected || disabled) return
    try {
      onApply(selected.inputType, selected.prompt)
      applied.current = true
      setSelected(null)
      setError('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '模板暂时无法应用，请检查当前可用模式。')
    }
  }

  return (
    <section className="prompt-templates" aria-labelledby="prompt-templates-heading">
      <div className="prompt-template-heading">
        <h2 id="prompt-templates-heading">提示词模板</h2>
        <div className="prompt-template-filters scroll-surface" role="group" aria-label="模板分类">
          {categories.map(value => <Button key={value} type="button" size="sm" variant="filter" aria-pressed={category === value} onClick={() => selectCategory(value)}>{value}</Button>)}
        </div>
        <div className="prompt-template-scroll-controls" role="group" aria-label="滚动提示词模板">
          <Button type="button" size="icon-lg" variant="outline" disabled={railEdges.start} aria-label="向左滚动模板" onClick={() => scrollTemplates(-1)}><ArrowLeft aria-hidden="true" /></Button>
          <Button type="button" size="icon-lg" variant="outline" disabled={railEdges.end} aria-label="向右滚动模板" onClick={() => scrollTemplates(1)}><ArrowRight aria-hidden="true" /></Button>
        </div>
      </div>
      <div key={category} className="prompt-template-grid" ref={rail} role="group" aria-label="提示词模板列表">
        {shown.map(template => {
          return <button type="button" key={template.id} className="prompt-template-card" data-scene={template.id} aria-label={'查看模板 ' + template.title} onFocus={event => revealFocusedTemplate(event.currentTarget)} onClick={event => { selectedTrigger.current = event.currentTarget; setError(''); setSelected(template) }}>
            <span className="prompt-template-cover"><TemplateArt scene={template.id} cover /><span className="prompt-template-arrow"><ArrowRight aria-hidden="true" /></span></span>
            <span className="prompt-template-card-title">{template.title}</span>
          </button>
        })}
      </div>
      <Dialog open={!!selected} onOpenChange={open => { if (!open) { setSelected(null); setError('') } }}>
        <DialogContent className="prompt-template-dialog" onCloseAutoFocus={event => {
          event.preventDefault()
          if (applied.current) {
            applied.current = false
            document.getElementById('prompt')?.focus({ preventScroll: true })
          } else {
            selectedTrigger.current?.focus({ preventScroll: true })
          }
        }}>
          <DialogHeader><DialogTitle>{selected?.title}</DialogTitle><DialogDescription>应用后将替换当前草稿的提示词与创作模式。准备好自己的素材，重新预估并确认后才会生成。</DialogDescription></DialogHeader>
          {selected && <>
            <div className="prompt-template-preview" data-scene={selected.id}><TemplateArt scene={selected.id} /><span>构图示意</span></div>
            <div className="prompt-template-detail"><span className="prompt-template-detail-label"><Clapperboard aria-hidden="true" />{inputLabels[selected.inputType]}</span><p>{selected.prompt}</p><div className="prompt-template-materials"><strong>素材准备</strong><span>{selected.materials}</span></div></div>
            {disabled && <p role="status" className="text-sm text-muted-foreground">当前草稿暂时不可替换，请先处理创作页的提示。</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter><Button type="button" variant="outline" onClick={() => setSelected(null)}>保留当前草稿</Button><Button type="button" disabled={disabled} onClick={apply}>应用到草稿<ArrowRight aria-hidden="true" /></Button></DialogFooter>
          </>}
        </DialogContent>
      </Dialog>
    </section>
  )
}
