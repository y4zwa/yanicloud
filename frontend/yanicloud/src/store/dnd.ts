import { ref } from 'vue'
import type { NodeItem } from '@/api'

/**
 * Состояние перетаскивания карточки (файла или папки) внутри приложения.
 *
 * Хранится в общем сторе, а не локально в FilesView, потому что о переносе
 * должны знать и другие части интерфейса: боковая панель («Файлы» → главная)
 * и хлебные крошки. Иначе навигацию во время drag-and-drop не сделать.
 */
export const draggedNode = ref<NodeItem | null>(null)
export const isCardDragging = ref(false)
/** Что именно тащим: один узел или всё выделение целиком. */
export const draggedItems = ref<NodeItem[]>([])

export function beginCardDrag(node: NodeItem, items: NodeItem[] = []): void {
  draggedNode.value = node
  draggedItems.value = items.length ? items : [node]
  isCardDragging.value = true
}

export function endCardDrag(): void {
  isCardDragging.value = false
  draggedNode.value = null
  draggedItems.value = []
}

/** Задержка, после которой наведение на путь/пункт меню открывает его. */
export const DRAG_OPEN_DELAY = 450
