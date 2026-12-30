// app.js — Application Logic & Service Worker Registration

// 1. Service Worker Registration
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        console.log('Service Worker registered with scope:', reg.scope);
      })
      .catch((err) => {
        console.error('Service Worker registration failed:', err);
      });
  });
}

// 2. Work Tracker Notes Application
(function () {
  const STORAGE_KEY = 'light_notes_pwa_v1';
  const PRIORITIES = ['none', 'medium', 'high', 'dynamic'];
  const PRIORITY_LABELS = {
    none: 'None',
    medium: 'Medium',
    high: 'High',
    dynamic: 'Dynamic',
    overdue: 'Overdue'
  };
  const PRIORITY_TIERS = {
    overdue: 4,
    high: 3,
    medium: 2,
    none: 1
  };
  const LONG_PRESS_MS = 380;
  const MOVE_CANCEL_PX = 8;
  const AUTO_SCROLL_ZONE = 48;
  const AUTO_SCROLL_MAX_SPEED = 10;
  const SWIPE_ACTION_WIDTH = 80;
  const SWIPE_EDGE_GUARD_PX = 24;
  const UNDO_TIMEOUT_MS = 5000;

  const listView = document.getElementById('list-view');
  const editorView = document.getElementById('editor-view');
  const notesScrollEl = document.querySelector('.notes-scroll');
  const notesListEl = document.getElementById('notes-list');
  const emptyStateEl = document.getElementById('empty-state');
  const emptyTitleEl = document.getElementById('empty-title');
  const emptyDescEl = document.getElementById('empty-desc');
  const searchInput = document.getElementById('search-input');
  const searchClear = document.getElementById('search-clear');
  const newNoteBtn = document.getElementById('new-note-btn');

  const backBtn = document.getElementById('back-btn');
  const doneBtn = document.getElementById('done-btn');
  const deleteBtn = document.getElementById('delete-btn');
  const editorMeta = document.getElementById('editor-meta');
  const priorityPicker = document.getElementById('priority-picker');
  const priorityButtons = Array.from(
    priorityPicker.querySelectorAll('.priority-option')
  );
  const dynamicDeadlineWrap = document.getElementById('dynamic-deadline-wrap');
  const completionInput = document.getElementById('completion-input');
  const noteTitleInput = document.getElementById('note-title');
  const noteContentInput = document.getElementById('note-content');
  const checklistItemsEl = document.getElementById('checklist-items');
  const addChecklistBtn = document.getElementById('add-checklist-btn');
  const editorBodyEl = document.querySelector('.editor-body');

  const undoToast = document.getElementById('undo-toast');
  const undoTextEl = document.getElementById('undo-text');
  const undoBtn = document.getElementById('undo-btn');

  const deleteModal = document.getElementById('delete-modal');
  const cancelDeleteBtn = document.getElementById('cancel-delete-btn');
  const confirmDeleteBtn = document.getElementById('confirm-delete-btn');

  function normalizePriority(value) {
    return PRIORITIES.includes(value) ? value : 'none';
  }

  function toDatetimeLocalString(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return (
      d.getFullYear() +
      '-' +
      pad(d.getMonth() + 1) +
      '-' +
      pad(d.getDate()) +
      'T' +
      pad(d.getHours()) +
      ':' +
      pad(d.getMinutes())
    );
  }

  function formatDeadline(ts, isOverdue) {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();

    const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (sameDay) {
      return isOverdue ? 'Overdue (' + timeStr + ')' : 'Due ' + timeStr;
    }
    const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return isOverdue
      ? 'Overdue (' + dateStr + ', ' + timeStr + ')'
      : 'Due ' + dateStr + ', ' + timeStr;
  }

  function getEffectivePriority(note) {
    if (!note) return 'none';
    if (note.priority !== 'dynamic') return normalizePriority(note.priority);
    if (!note.completionAt) return 'none';
    const now = Date.now();
    if (now >= note.completionAt) return 'overdue';
    const start = note.dynamicStartAt || note.createdAt || now;
    if (note.completionAt <= start) return 'overdue';
    const segment = (note.completionAt - start) / 3;
    if (now < start + segment) return 'none';
    if (now < start + segment * 2) return 'medium';
    return 'high';
  }

  function compareNotesByPriorityAndOrder(a, b) {
    const tierA = PRIORITY_TIERS[getEffectivePriority(a)] || 1;
    const tierB = PRIORITY_TIERS[getEffectivePriority(b)] || 1;
    if (tierA !== tierB) {
      return tierB - tierA;
    }
    const orderA = typeof a.order === 'number' ? a.order : 0;
    const orderB = typeof b.order === 'number' ? b.order : 0;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  }

  function sortNotesByPriority() {
    notes.sort(compareNotesByPriorityAndOrder);
    syncNoteOrder();
  }

  let notes = loadNotes();
  let activeNoteId = null;
  let searchQuery = '';
  let activeDrag = null;
  let suppressNextClick = false;
  let openSwipeRow = null;
  let swipeActive = false;
  let pendingUndo = null;

  function suppressClickBriefly() {
    suppressNextClick = true;
    setTimeout(() => {
      suppressNextClick = false;
    }, 50);
  }

  // Returns how far to scroll a container while a finger drags near its top or bottom edge
  function getAutoScrollDelta(containerEl, pointerY) {
    const rect = containerEl.getBoundingClientRect();
    if (pointerY < rect.top + AUTO_SCROLL_ZONE) {
      const ratio = (rect.top + AUTO_SCROLL_ZONE - pointerY) / AUTO_SCROLL_ZONE;
      return -Math.ceil(Math.min(1, ratio) * AUTO_SCROLL_MAX_SPEED);
    }
    if (pointerY > rect.bottom - AUTO_SCROLL_ZONE) {
      const ratio = (pointerY - (rect.bottom - AUTO_SCROLL_ZONE)) / AUTO_SCROLL_ZONE;
      return Math.ceil(Math.min(1, ratio) * AUTO_SCROLL_MAX_SPEED);
    }
    return 0;
  }

  function loadNotes() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      const normalized = parsed.map((n) => ({
        ...n,
        priority: normalizePriority(n.priority),
        completionAt: typeof n.completionAt === 'number' ? n.completionAt : null,
        dynamicStartAt: typeof n.dynamicStartAt === 'number' ? n.dynamicStartAt : null
      }));

      normalized.sort(compareNotesByPriorityAndOrder);
      normalized.forEach((n, idx) => {
        n.order = idx;
      });
      return normalized;
    } catch (e) {
      return [];
    }
  }

  function saveNotes() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
    } catch (e) {
      // Best-effort persistence in sandboxed environments
    }
  }

  function syncNoteOrder() {
    notes.forEach((n, idx) => {
      n.order = idx;
    });
    saveNotes();
  }

  function formatTimestamp(ts) {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();

    if (sameDay) {
      return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function formatFullTimestamp(ts) {
    const d = new Date(ts);
    return (
      'Edited ' +
      d.toLocaleDateString([], {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      }) +
      ' at ' +
      d.toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit'
      })
    );
  }

  function applyReorderedIds(orderedVisibleIds, movedNoteId) {
    const visibleSet = new Set(orderedVisibleIds);
    const noteById = new Map(notes.map((n) => [n.id, n]));
    const reorderedVisible = orderedVisibleIds
      .map((id) => noteById.get(id))
      .filter(Boolean);

    if (movedNoteId) {
      const movedNote = noteById.get(movedNoteId);
      if (movedNote) {
        const idx = reorderedVisible.indexOf(movedNote);
        const prevNote = idx > 0 ? reorderedVisible[idx - 1] : null;
        const nextNote =
          idx < reorderedVisible.length - 1 ? reorderedVisible[idx + 1] : null;
        const prevTier = prevNote ? getEffectivePriority(prevNote) : null;
        const nextTier = nextNote ? getEffectivePriority(nextNote) : null;
        const currentTier = getEffectivePriority(movedNote);

        let targetTier = null;
        if (prevTier && nextTier && prevTier === nextTier) {
          targetTier = prevTier;
        } else if (!prevTier && nextTier) {
          targetTier = nextTier;
        } else if (prevTier && !nextTier) {
          targetTier = prevTier;
        } else if (prevTier && nextTier && prevTier !== nextTier) {
          if (currentTier === prevTier || currentTier === nextTier) {
            targetTier = currentTier;
          } else {
            targetTier = nextTier === 'overdue' ? prevTier : nextTier;
          }
        }

        if (targetTier && targetTier !== currentTier) {
          movedNote.priority = targetTier === 'overdue' ? 'high' : targetTier;
          movedNote.completionAt = null;
          movedNote.dynamicStartAt = null;
          movedNote.updatedAt = Date.now();
        }
      }
    }

    let cursor = 0;
    notes = notes.map((n) => (visibleSet.has(n.id) ? reorderedVisible[cursor++] : n));
    syncNoteOrder();
  }

  function moveNoteByStep(noteId, delta) {
    const visibleCards = Array.from(notesListEl.querySelectorAll('.note-card'));
    const ids = visibleCards.map((el) => el.dataset.noteId);
    const fromIdx = ids.indexOf(noteId);
    const toIdx = fromIdx + delta;
    if (fromIdx === -1 || toIdx < 0 || toIdx >= ids.length) return;

    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    applyReorderedIds(ids, noteId);
    renderList();

    const movedEl = notesListEl.querySelector(
      '.note-card[data-note-id="' + noteId + '"]'
    );
    if (movedEl) movedEl.focus();
  }

  function updateDragPosition() {
    if (!activeDrag) return;
    const dy = activeDrag.currentY - activeDrag.startY;
    activeDrag.row.style.transform =
      'translate3d(0, ' + dy + 'px, 0) scale(1.02)';

    const dragCenterY = activeDrag.rect.top + dy + activeDrag.rect.height / 2;
    const siblings = Array.from(
      notesListEl.querySelectorAll('.note-row:not(.dragging)')
    );
    let insertBeforeEl = null;

    for (const sibling of siblings) {
      const sibRect = sibling.getBoundingClientRect();
      const sibMid = sibRect.top + sibRect.height / 2;
      if (dragCenterY < sibMid) {
        insertBeforeEl = sibling;
        break;
      }
    }

    if (insertBeforeEl) {
      if (activeDrag.placeholder.nextElementSibling !== insertBeforeEl) {
        notesListEl.insertBefore(activeDrag.placeholder, insertBeforeEl);
      }
    } else if (activeDrag.placeholder.nextElementSibling !== null) {
      notesListEl.appendChild(activeDrag.placeholder);
    }
  }

  function stepAutoScroll() {
    if (!activeDrag) return;
    const scrollDelta = getAutoScrollDelta(notesScrollEl, activeDrag.currentY);

    if (scrollDelta !== 0) {
      const prevTop = notesScrollEl.scrollTop;
      notesScrollEl.scrollTop += scrollDelta;
      if (notesScrollEl.scrollTop !== prevTop) {
        updateDragPosition();
      }
    }

    activeDrag.rafId = requestAnimationFrame(stepAutoScroll);
  }

  // Swipe-to-delete helpers
  function setCardOffset(row, offset, animate) {
    const card = row.querySelector('.note-card');
    if (!card) return;
    card.style.transition = animate ? '' : 'none';
    card.style.transform = offset ? 'translate3d(' + offset + 'px, 0, 0)' : '';
    if (offset !== 0) {
      row.classList.add('swiping');
    } else if (animate) {
      // Keep the delete button visible until the card has slid back over it
      setTimeout(() => {
        if (!card.style.transform) row.classList.remove('swiping');
      }, 160);
    } else {
      row.classList.remove('swiping');
    }
  }

  function closeOpenSwipe(animate = true) {
    if (!openSwipeRow) return;
    const row = openSwipeRow;
    openSwipeRow = null;
    row.classList.remove('swipe-open');
    setCardOffset(row, 0, animate);
  }

  function attachCardGestures(row, card) {
    let pressTimer = null;
    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let pointerId = null;
    let swipe = null;

    function cancelPendingPress() {
      if (pressTimer !== null) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
      window.removeEventListener('pointermove', onPendingMove);
      window.removeEventListener('pointerup', cancelPendingPress);
      window.removeEventListener('pointercancel', cancelPendingPress);
    }

    function onPendingMove(e) {
      if (e.pointerId !== pointerId) return;
      lastY = e.clientY;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.hypot(dx, dy) <= MOVE_CANCEL_PX) return;

      // Moved too far for a long-press: either start a sideways swipe or let the list scroll
      cancelPendingPress();
      const isOpen = openSwipeRow === row;
      const isHorizontal = Math.abs(dx) > Math.abs(dy);
      // Swipes from the screen edges belong to Android's back gesture
      const nearEdge =
        startX < SWIPE_EDGE_GUARD_PX ||
        startX > window.innerWidth - SWIPE_EDGE_GUARD_PX;
      if (isHorizontal && !nearEdge && (dx < 0 || isOpen)) {
        beginSwipe(e);
      }
    }

    function beginSwipe(e) {
      if (openSwipeRow && openSwipeRow !== row) closeOpenSwipe();
      const baseOffset = openSwipeRow === row ? -SWIPE_ACTION_WIDTH : 0;
      swipe = { baseOffset, offset: baseOffset };
      swipeActive = true;

      window.addEventListener('pointermove', onSwipeMove);
      window.addEventListener('pointerup', finishSwipe);
      window.addEventListener('pointercancel', finishSwipe);
      onSwipeMove(e);
    }

    function onSwipeMove(e) {
      if (!swipe || e.pointerId !== pointerId) return;
      let next = swipe.baseOffset + (e.clientX - startX);
      if (next > 0) next = 0;
      if (next < -SWIPE_ACTION_WIDTH) {
        // Resist pulling further than the delete button
        next = -SWIPE_ACTION_WIDTH + (next + SWIPE_ACTION_WIDTH) * 0.3;
      }
      swipe.offset = next;
      setCardOffset(row, next, false);
    }

    function finishSwipe(e) {
      if (!swipe || (e && e.pointerId !== pointerId)) return;
      window.removeEventListener('pointermove', onSwipeMove);
      window.removeEventListener('pointerup', finishSwipe);
      window.removeEventListener('pointercancel', finishSwipe);

      const shouldOpen =
        e.type !== 'pointercancel' && swipe.offset < -SWIPE_ACTION_WIDTH / 2;
      swipe = null;
      swipeActive = false;

      if (shouldOpen) {
        openSwipeRow = row;
        row.classList.add('swipe-open');
        setCardOffset(row, -SWIPE_ACTION_WIDTH, true);
      } else {
        if (openSwipeRow === row) openSwipeRow = null;
        row.classList.remove('swipe-open');
        setCardOffset(row, 0, true);
      }
      suppressClickBriefly();
    }

    function onDragMove(e) {
      if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
      activeDrag.currentY = e.clientY;
      updateDragPosition();
    }

    function onDragTouchMove(e) {
      if (activeDrag) {
        e.preventDefault();
      }
    }

    function onPreventContextMenu(e) {
      e.preventDefault();
    }

    function finishDrag(e) {
      if (!activeDrag) return;
      if (e && e.pointerId !== undefined && e.pointerId !== activeDrag.pointerId) {
        return;
      }

      const drag = activeDrag;
      activeDrag = null;

      window.removeEventListener('pointermove', onDragMove);
      window.removeEventListener('touchmove', onDragTouchMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('contextmenu', onPreventContextMenu);

      if (drag.rafId !== null) {
        cancelAnimationFrame(drag.rafId);
      }

      document.body.classList.remove('is-dragging-card');

      notesListEl.insertBefore(drag.row, drag.placeholder);
      drag.placeholder.remove();

      drag.row.classList.remove('dragging');
      drag.row.style.top = '';
      drag.row.style.left = '';
      drag.row.style.width = '';
      drag.row.style.transform = '';

      const orderedIds = Array.from(
        notesListEl.querySelectorAll('.note-card')
      ).map((el) => el.dataset.noteId);
      const movedNoteId = drag.card.dataset.noteId;
      applyReorderedIds(orderedIds, movedNoteId);
      renderList();

      suppressClickBriefly();
    }

    function beginDrag() {
      cancelPendingPress();
      if (activeDrag || swipe || !row.isConnected) return;
      closeOpenSwipe(false);

      if (typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(15);
        } catch (err) {
          // Ignore vibration restrictions
        }
      }

      const rect = row.getBoundingClientRect();
      const placeholder = document.createElement('div');
      placeholder.className = 'note-card-placeholder';
      placeholder.style.height = rect.height + 'px';
      notesListEl.insertBefore(placeholder, row);

      row.classList.add('dragging');
      row.style.top = rect.top + 'px';
      row.style.left = rect.left + 'px';
      row.style.width = rect.width + 'px';

      document.body.classList.add('is-dragging-card');

      activeDrag = {
        row,
        card,
        placeholder,
        rect,
        startY,
        currentY: lastY,
        pointerId,
        rafId: null
      };

      updateDragPosition();
      activeDrag.rafId = requestAnimationFrame(stepAutoScroll);

      window.addEventListener('pointermove', onDragMove);
      window.addEventListener('touchmove', onDragTouchMove, { passive: false });
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
      window.addEventListener('contextmenu', onPreventContextMenu);
    }

    card.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || activeDrag || swipe) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      startX = e.clientX;
      startY = e.clientY;
      lastY = e.clientY;
      pointerId = e.pointerId;

      window.addEventListener('pointermove', onPendingMove);
      window.addEventListener('pointerup', cancelPendingPress);
      window.addEventListener('pointercancel', cancelPendingPress);

      pressTimer = setTimeout(beginDrag, LONG_PRESS_MS);
    });
  }

  // Delete from the list with a short Undo window
  function hideUndoToast() {
    if (pendingUndo) clearTimeout(pendingUndo.timer);
    pendingUndo = null;
    undoToast.classList.remove('visible');
  }

  function showUndoToast(note, index) {
    if (pendingUndo) clearTimeout(pendingUndo.timer);
    pendingUndo = { note, index, timer: setTimeout(hideUndoToast, UNDO_TIMEOUT_MS) };
    const title = (note.title || '').trim();
    undoTextEl.textContent = title ? 'Deleted "' + title + '"' : 'Note deleted';
    undoToast.classList.add('visible');
  }

  function deleteNoteWithUndo(noteId) {
    const index = notes.findIndex((n) => n.id === noteId);
    if (index === -1) return;
    const [removed] = notes.splice(index, 1);
    syncNoteOrder();
    renderList();
    showUndoToast(removed, index);
  }

  function undoLastDelete() {
    if (!pendingUndo) return;
    const { note, index } = pendingUndo;
    hideUndoToast();
    notes.splice(Math.min(index, notes.length), 0, note);
    sortNotesByPriority();
    renderList();
  }

  function renderList() {
    const q = searchQuery.trim().toLowerCase();
    const filtered = notes.filter((n) => {
      if (!q) return true;
      const inTitle = n.title && n.title.toLowerCase().includes(q);
      const inContent = n.content && n.content.toLowerCase().includes(q);
      const inChecklist =
        Array.isArray(n.checklist) &&
        n.checklist.some(
          (item) => item.text && item.text.toLowerCase().includes(q)
        );
      return inTitle || inContent || inChecklist;
    });

    openSwipeRow = null;
    notesListEl.innerHTML = '';

    if (filtered.length === 0) {
      emptyStateEl.hidden = false;
      if (notes.length === 0 || !q) {
        emptyTitleEl.textContent = 'Notes empty';
        emptyDescEl.textContent = 'Tap the + button below to write your first note.';
      } else {
        emptyTitleEl.textContent = 'No matching notes';
        emptyDescEl.textContent = 'Try a different search term.';
      }
      return;
    }

    emptyStateEl.hidden = true;

    filtered.forEach((note) => {
      const effectivePriority = getEffectivePriority(note);

      const row = document.createElement('div');
      row.className = 'note-row';
      row.dataset.noteId = note.id;

      const deleteAction = document.createElement('button');
      deleteAction.type = 'button';
      deleteAction.className = 'note-swipe-action';
      deleteAction.tabIndex = -1;
      deleteAction.setAttribute('aria-label', 'Delete note');
      deleteAction.innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>';
      deleteAction.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteNoteWithUndo(note.id);
      });
      row.appendChild(deleteAction);

      const card = document.createElement('div');
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.className = 'note-card';
      card.dataset.noteId = note.id;
      card.dataset.priority = effectivePriority;

      card.addEventListener('click', () => {
        if (suppressNextClick) return;
        if (openSwipeRow === row) {
          closeOpenSwipe();
          return;
        }
        openNote(note.id);
      });

      card.addEventListener('keydown', (e) => {
        if (e.altKey && e.key === 'ArrowUp') {
          e.preventDefault();
          moveNoteByStep(note.id, -1);
          return;
        }
        if (e.altKey && e.key === 'ArrowDown') {
          e.preventDefault();
          moveNoteByStep(note.id, 1);
          return;
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openNote(note.id);
        }
      });

      attachCardGestures(row, card);

      const titleEl = document.createElement('h2');
      titleEl.className =
        'note-card-title' + (note.title.trim() ? '' : ' untitled');
      titleEl.textContent = note.title.trim() || 'Untitled note';

      card.appendChild(titleEl);

      const checklistPreview = Array.isArray(note.checklist)
        ? note.checklist
            .filter((item) => item.text && item.text.trim())
            .map((item) => (item.done ? '☑ ' : '☐ ') + item.text.trim())
            .join(' · ')
        : '';

      const previewText = note.content.trim() || checklistPreview;
      if (previewText) {
        const previewEl = document.createElement('p');
        previewEl.className = 'note-card-preview';
        previewEl.textContent = previewText;
        card.appendChild(previewEl);
      }

      const footerEl = document.createElement('div');
      footerEl.className = 'note-card-footer';

      const footerLeft = document.createElement('div');
      footerLeft.className = 'note-card-footer-left';

      const dateEl = document.createElement('span');
      dateEl.className = 'note-card-date';
      dateEl.textContent = formatTimestamp(note.updatedAt);
      footerLeft.appendChild(dateEl);

      if (note.priority === 'dynamic' && note.completionAt) {
        const deadlineEl = document.createElement('span');
        deadlineEl.className =
          'note-card-deadline' + (effectivePriority === 'overdue' ? ' overdue' : '');
        deadlineEl.textContent = formatDeadline(
          note.completionAt,
          effectivePriority === 'overdue'
        );
        footerLeft.appendChild(deadlineEl);
      }

      footerEl.appendChild(footerLeft);

      if (effectivePriority !== 'none') {
        const priorityEl = document.createElement('span');
        priorityEl.className = 'note-card-priority ' + effectivePriority;
        priorityEl.textContent = PRIORITY_LABELS[effectivePriority];
        footerEl.appendChild(priorityEl);
      }

      card.appendChild(footerEl);
      row.appendChild(card);
      notesListEl.appendChild(row);
    });
  }

  function showView(view) {
    listView.classList.toggle('active', view === 'list');
    editorView.classList.toggle('active', view === 'editor');
  }

  function createNewNote() {
    const now = Date.now();
    const note = {
      id: 'note_' + now + '_' + Math.random().toString(36).slice(2, 7),
      title: '',
      content: '',
      checklist: [],
      priority: 'none',
      completionAt: null,
      dynamicStartAt: null,
      order: 0,
      createdAt: now,
      updatedAt: now
    };
    notes.unshift(note);
    sortNotesByPriority();
    openNote(note.id, true);
  }

  function setPriorityUI(priority, completionAt) {
    const normalized = normalizePriority(priority);
    priorityButtons.forEach((btn) => {
      const isSelected = btn.dataset.priority === normalized;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    });
    if (normalized === 'dynamic') {
      dynamicDeadlineWrap.hidden = false;
      completionInput.value = toDatetimeLocalString(completionAt);
    } else {
      dynamicDeadlineWrap.hidden = true;
    }
  }

  function setActiveNotePriority(priority) {
    if (!activeNoteId) return;
    const note = notes.find((n) => n.id === activeNoteId);
    if (!note) return;
    const nextPriority = normalizePriority(priority);
    if (normalizePriority(note.priority) !== nextPriority) {
      note.priority = nextPriority;
      if (nextPriority === 'dynamic') {
        if (!note.completionAt || note.completionAt <= Date.now()) {
          note.completionAt = Date.now() + 2 * 60 * 60 * 1000;
        }
        note.dynamicStartAt = Date.now();
      } else {
        note.completionAt = null;
        note.dynamicStartAt = null;
      }
      touchActiveNote(note);
      sortNotesByPriority();
    }
    setPriorityUI(nextPriority, note.completionAt);
  }

  function touchActiveNote(note) {
    note.updatedAt = Date.now();
    editorMeta.textContent = formatFullTimestamp(note.updatedAt);
    saveNotes();
  }

  function moveChecklistItem(note, itemId, delta) {
    const from = note.checklist.findIndex((c) => c.id === itemId);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= note.checklist.length) return;
    const [moved] = note.checklist.splice(from, 1);
    note.checklist.splice(to, 0, moved);
    touchActiveNote(note);
    renderChecklist(note);
    const handle = checklistItemsEl.querySelector(
      '.checklist-row[data-item-id="' + itemId + '"] .checklist-handle'
    );
    if (handle) handle.focus();
  }

  // Drag a checklist row by its grip handle. The drag starts on press (no long-press),
  // because holding a text field on Android selects its text instead.
  function attachChecklistDrag(handle, row, note) {
    let drag = null;

    function updatePosition() {
      const dy = drag.currentY - drag.startY;
      row.style.transform = 'translate3d(0, ' + dy + 'px, 0)';

      const centerY = drag.rect.top + dy + drag.rect.height / 2;
      const siblings = Array.from(
        checklistItemsEl.querySelectorAll('.checklist-row:not(.dragging)')
      );
      const insertBeforeEl =
        siblings.find((sib) => {
          const r = sib.getBoundingClientRect();
          return centerY < r.top + r.height / 2;
        }) || null;

      if (insertBeforeEl) {
        if (drag.placeholder.nextElementSibling !== insertBeforeEl) {
          checklistItemsEl.insertBefore(drag.placeholder, insertBeforeEl);
        }
      } else if (drag.placeholder.nextElementSibling !== null) {
        checklistItemsEl.appendChild(drag.placeholder);
      }
    }

    function stepScroll() {
      if (!drag) return;
      const delta = getAutoScrollDelta(editorBodyEl, drag.currentY);
      if (delta !== 0) {
        const prevTop = editorBodyEl.scrollTop;
        editorBodyEl.scrollTop += delta;
        if (editorBodyEl.scrollTop !== prevTop) updatePosition();
      }
      drag.rafId = requestAnimationFrame(stepScroll);
    }

    function finish(e) {
      if (!drag || (e && e.pointerId !== drag.pointerId)) return;
      const current = drag;
      drag = null;
      cancelAnimationFrame(current.rafId);
      document.body.classList.remove('is-dragging-card');

      checklistItemsEl.insertBefore(row, current.placeholder);
      current.placeholder.remove();
      row.classList.remove('dragging');
      row.style.top = '';
      row.style.left = '';
      row.style.width = '';
      row.style.transform = '';

      const orderedIds = Array.from(
        checklistItemsEl.querySelectorAll('.checklist-row')
      ).map((el) => el.dataset.itemId);
      const byId = new Map(note.checklist.map((c) => [c.id, c]));
      const reordered = orderedIds.map((id) => byId.get(id)).filter(Boolean);
      const changed = reordered.some((c, i) => c !== note.checklist[i]);
      if (changed && reordered.length === note.checklist.length) {
        note.checklist = reordered;
        touchActiveNote(note);
      }
      renderChecklist(note);
    }

    handle.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || drag) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();

      const rect = row.getBoundingClientRect();
      const placeholder = document.createElement('div');
      placeholder.className = 'checklist-row-placeholder';
      placeholder.style.height = rect.height + 'px';
      checklistItemsEl.insertBefore(placeholder, row);

      row.classList.add('dragging');
      row.style.top = rect.top + 'px';
      row.style.left = rect.left + 'px';
      row.style.width = rect.width + 'px';
      document.body.classList.add('is-dragging-card');

      drag = {
        placeholder,
        rect,
        startY: e.clientY,
        currentY: e.clientY,
        pointerId: e.pointerId,
        rafId: null
      };
      try {
        handle.setPointerCapture(e.pointerId);
      } catch (err) {
        // Capture is best-effort
      }
      if (typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(10);
        } catch (err) {
          // Ignore vibration restrictions
        }
      }
      drag.rafId = requestAnimationFrame(stepScroll);
    });

    handle.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      drag.currentY = e.clientY;
      updatePosition();
    });

    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
    handle.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  function renderChecklist(note, focusId) {
    if (!Array.isArray(note.checklist)) note.checklist = [];
    checklistItemsEl.innerHTML = '';

    note.checklist.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'checklist-row';
      row.dataset.itemId = item.id;

      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'checklist-handle';
      handle.setAttribute('aria-label', 'Reorder item (use arrow keys)');
      handle.innerHTML =
        '<svg width="14" height="18" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="3" r="1.4"></circle><circle cx="7" cy="3" r="1.4"></circle><circle cx="3" cy="8" r="1.4"></circle><circle cx="7" cy="8" r="1.4"></circle><circle cx="3" cy="13" r="1.4"></circle><circle cx="7" cy="13" r="1.4"></circle></svg>';
      handle.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          moveChecklistItem(note, item.id, e.key === 'ArrowUp' ? -1 : 1);
        }
      });
      attachChecklistDrag(handle, row, note);

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'checklist-checkbox';
      checkbox.checked = Boolean(item.done);
      checkbox.setAttribute(
        'aria-label',
        item.text ? 'Mark "' + item.text + '" complete' : 'Checklist item'
      );

      const textInput = document.createElement('input');
      textInput.type = 'text';
      textInput.className = 'checklist-input' + (item.done ? ' done' : '');
      textInput.value = item.text || '';
      textInput.placeholder = 'List item';
      textInput.setAttribute('aria-label', 'Checklist item text');

      checkbox.addEventListener('change', () => {
        item.done = checkbox.checked;
        textInput.classList.toggle('done', item.done);
        touchActiveNote(note);
      });

      textInput.addEventListener('input', () => {
        item.text = textInput.value;
        touchActiveNote(note);
      });

      textInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addChecklistItem(item.id);
        }
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'checklist-remove';
      removeBtn.setAttribute('aria-label', 'Remove checklist item');
      removeBtn.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
      removeBtn.addEventListener('click', () => {
        note.checklist = note.checklist.filter((c) => c.id !== item.id);
        touchActiveNote(note);
        renderChecklist(note);
      });

      row.appendChild(handle);
      row.appendChild(checkbox);
      row.appendChild(textInput);
      row.appendChild(removeBtn);
      checklistItemsEl.appendChild(row);

      if (focusId && item.id === focusId) {
        textInput.focus();
      }
    });
  }

  function addChecklistItem(afterId) {
    if (!activeNoteId) return;
    const note = notes.find((n) => n.id === activeNoteId);
    if (!note) return;
    if (!Array.isArray(note.checklist)) note.checklist = [];

    const newItem = {
      id: 'chk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      text: '',
      done: false
    };

    if (afterId) {
      const idx = note.checklist.findIndex((c) => c.id === afterId);
      if (idx !== -1) {
        note.checklist.splice(idx + 1, 0, newItem);
      } else {
        note.checklist.push(newItem);
      }
    } else {
      note.checklist.push(newItem);
    }

    touchActiveNote(note);
    renderChecklist(note, newItem.id);
  }

  function openNote(id, isNew) {
    const note = notes.find((n) => n.id === id);
    if (!note) return;
    if (!Array.isArray(note.checklist)) note.checklist = [];
    note.priority = normalizePriority(note.priority);
    activeNoteId = id;
    hideUndoToast();
    noteTitleInput.value = note.title;
    noteContentInput.value = note.content;
    editorMeta.textContent = formatFullTimestamp(note.updatedAt);
    setPriorityUI(note.priority, note.completionAt);
    renderChecklist(note);
    showView('editor');
    if (window.location.hash !== '#editor') {
      history.pushState({ view: 'editor', noteId: id }, '', '#editor');
    }
    if (isNew) {
      noteTitleInput.focus();
    }
  }

  function persistActiveNote() {
    if (!activeNoteId) return;
    const note = notes.find((n) => n.id === activeNoteId);
    if (!note) return;

    const nextTitle = noteTitleInput.value;
    const nextContent = noteContentInput.value;

    if (note.title !== nextTitle || note.content !== nextContent) {
      note.title = nextTitle;
      note.content = nextContent;
      touchActiveNote(note);
    }
  }

  function closeEditor(fromHistory = false) {
    if (activeNoteId) {
      const note = notes.find((n) => n.id === activeNoteId);
      const hasChecklistText =
        note &&
        Array.isArray(note.checklist) &&
        note.checklist.some((c) => c.text && c.text.trim());
      if (
        note &&
        !noteTitleInput.value.trim() &&
        !noteContentInput.value.trim() &&
        !hasChecklistText
      ) {
        notes = notes.filter((n) => n.id !== activeNoteId);
        syncNoteOrder();
      } else {
        persistActiveNote();
        sortNotesByPriority();
      }
    }
    activeNoteId = null;
    closeDeleteModal();
    renderList();
    showView('list');

    if (!fromHistory && window.location.hash === '#editor') {
      history.back();
    }
  }

  function openDeleteModal() {
    deleteModal.classList.add('open');
    confirmDeleteBtn.focus();
  }

  function closeDeleteModal() {
    deleteModal.classList.remove('open');
  }

  function confirmDelete() {
    if (activeNoteId) {
      notes = notes.filter((n) => n.id !== activeNoteId);
      syncNoteOrder();
    }
    activeNoteId = null;
    closeDeleteModal();
    renderList();
    showView('list');

    if (window.location.hash === '#editor') {
      history.back();
    }
  }

  // Event listeners
  searchInput.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    searchClear.classList.toggle('visible', searchQuery.length > 0);
    renderList();
  });

  searchClear.addEventListener('click', () => {
    searchQuery = '';
    searchInput.value = '';
    searchClear.classList.remove('visible');
    renderList();
    searchInput.focus();
  });

  newNoteBtn.addEventListener('click', createNewNote);
  backBtn.addEventListener('click', () => closeEditor(false));
  doneBtn.addEventListener('click', () => closeEditor(false));

  noteTitleInput.addEventListener('input', persistActiveNote);
  noteContentInput.addEventListener('input', persistActiveNote);
  addChecklistBtn.addEventListener('click', () => addChecklistItem());
  priorityButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setActiveNotePriority(btn.dataset.priority);
    });
  });

  function onCompletionChange() {
    if (!activeNoteId) return;
    const note = notes.find((n) => n.id === activeNoteId);
    if (!note || note.priority !== 'dynamic') return;

    const val = completionInput.value;
    if (!val) return;
    const parsed = new Date(val).getTime();
    if (!isNaN(parsed)) {
      note.completionAt = parsed;
      if (!note.dynamicStartAt) {
        note.dynamicStartAt = Date.now();
      }
      touchActiveNote(note);
      sortNotesByPriority();
    }
  }

  completionInput.addEventListener('change', onCompletionChange);
  completionInput.addEventListener('input', onCompletionChange);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      sortNotesByPriority();
      renderList();
    }
  });

  setInterval(() => {
    if (document.visibilityState === 'visible') {
      const hasDynamic = notes.some((n) => n.priority === 'dynamic');
      if (hasDynamic && !activeDrag && !activeNoteId && !swipeActive && !openSwipeRow) {
        sortNotesByPriority();
        renderList();
      }
    }
  }, 60000);

  undoBtn.addEventListener('click', undoLastDelete);

  // Close an open swipe when tapping anywhere else or scrolling the list
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (openSwipeRow && !openSwipeRow.contains(e.target)) closeOpenSwipe();
    },
    true
  );
  notesScrollEl.addEventListener(
    'scroll',
    () => {
      if (openSwipeRow && !swipeActive) closeOpenSwipe();
    },
    { passive: true }
  );

  deleteBtn.addEventListener('click', openDeleteModal);
  cancelDeleteBtn.addEventListener('click', closeDeleteModal);
  confirmDeleteBtn.addEventListener('click', confirmDelete);
  deleteModal.addEventListener('click', (e) => {
    if (e.target === deleteModal) closeDeleteModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && deleteModal.classList.contains('open')) {
      closeDeleteModal();
    }
  });

  window.addEventListener('popstate', () => {
    if (editorView.classList.contains('active')) {
      closeEditor(true);
    }
  });

  window.addEventListener('pagehide', () => {
    if (editorView.classList.contains('active')) {
      closeEditor(true);
    }
  });

  if (window.location.hash === '#editor') {
    history.replaceState({ view: 'list' }, '', window.location.pathname + window.location.search);
  } else {
    history.replaceState({ view: 'list' }, '', window.location.href);
  }

  // Initial render
  renderList();
})();
