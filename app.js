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
  const PRIORITIES = ['none', 'medium', 'high'];
  const PRIORITY_LABELS = {
    none: 'None',
    medium: 'Medium',
    high: 'High'
  };
  const LONG_PRESS_MS = 380;
  const MOVE_CANCEL_PX = 8;
  const AUTO_SCROLL_ZONE = 48;
  const AUTO_SCROLL_MAX_SPEED = 10;

  let notes = loadNotes();
  let activeNoteId = null;
  let searchQuery = '';
  let activeDrag = null;
  let suppressNextClick = false;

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
  const noteTitleInput = document.getElementById('note-title');
  const noteContentInput = document.getElementById('note-content');
  const checklistItemsEl = document.getElementById('checklist-items');
  const addChecklistBtn = document.getElementById('add-checklist-btn');

  const deleteModal = document.getElementById('delete-modal');
  const cancelDeleteBtn = document.getElementById('cancel-delete-btn');
  const confirmDeleteBtn = document.getElementById('confirm-delete-btn');

  function normalizePriority(value) {
    return PRIORITIES.includes(value) ? value : 'none';
  }

  function loadNotes() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      const hasMissingOrder = parsed.some(
        (n) => typeof n.order !== 'number' || !Number.isFinite(n.order)
      );
      const normalized = parsed.map((n) => ({
        ...n,
        priority: normalizePriority(n.priority)
      }));

      if (hasMissingOrder) {
        normalized.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      } else {
        normalized.sort((a, b) => a.order - b.order);
      }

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

  function applyReorderedIds(orderedVisibleIds) {
    const visibleSet = new Set(orderedVisibleIds);
    const noteById = new Map(notes.map((n) => [n.id, n]));
    const reorderedVisible = orderedVisibleIds
      .map((id) => noteById.get(id))
      .filter(Boolean);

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
    applyReorderedIds(ids);
    renderList();

    const movedEl = notesListEl.querySelector(
      '.note-card[data-note-id="' + noteId + '"]'
    );
    if (movedEl) movedEl.focus();
  }

  function updateDragPosition() {
    if (!activeDrag) return;
    const dy = activeDrag.currentY - activeDrag.startY;
    activeDrag.card.style.transform =
      'translate3d(0, ' + dy + 'px, 0) scale(1.02)';

    const dragCenterY = activeDrag.rect.top + dy + activeDrag.rect.height / 2;
    const siblings = Array.from(
      notesListEl.querySelectorAll('.note-card:not(.dragging)')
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
    const scrollRect = notesScrollEl.getBoundingClientRect();
    let scrollDelta = 0;

    if (activeDrag.currentY < scrollRect.top + AUTO_SCROLL_ZONE) {
      const ratio =
        (scrollRect.top + AUTO_SCROLL_ZONE - activeDrag.currentY) /
        AUTO_SCROLL_ZONE;
      scrollDelta = -Math.ceil(Math.min(1, ratio) * AUTO_SCROLL_MAX_SPEED);
    } else if (activeDrag.currentY > scrollRect.bottom - AUTO_SCROLL_ZONE) {
      const ratio =
        (activeDrag.currentY - (scrollRect.bottom - AUTO_SCROLL_ZONE)) /
        AUTO_SCROLL_ZONE;
      scrollDelta = Math.ceil(Math.min(1, ratio) * AUTO_SCROLL_MAX_SPEED);
    }

    if (scrollDelta !== 0) {
      const prevTop = notesScrollEl.scrollTop;
      notesScrollEl.scrollTop += scrollDelta;
      if (notesScrollEl.scrollTop !== prevTop) {
        updateDragPosition();
      }
    }

    activeDrag.rafId = requestAnimationFrame(stepAutoScroll);
  }

  function attachLongPressDrag(card) {
    let pressTimer = null;

    function cancelPendingPress() {
      if (pressTimer !== null) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
      window.removeEventListener('pointermove', onPendingMove);
      window.removeEventListener('pointerup', cancelPendingPress);
      window.removeEventListener('pointercancel', cancelPendingPress);
    }

    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let pointerId = null;

    function onPendingMove(e) {
      if (e.pointerId !== pointerId) return;
      lastY = e.clientY;
      if (
        Math.hypot(e.clientX - startX, e.clientY - startY) > MOVE_CANCEL_PX
      ) {
        cancelPendingPress();
      }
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

      notesListEl.insertBefore(drag.card, drag.placeholder);
      drag.placeholder.remove();

      drag.card.classList.remove('dragging');
      drag.card.style.top = '';
      drag.card.style.left = '';
      drag.card.style.width = '';
      drag.card.style.transform = '';

      const orderedIds = Array.from(
        notesListEl.querySelectorAll('.note-card')
      ).map((el) => el.dataset.noteId);
      applyReorderedIds(orderedIds);

      suppressNextClick = true;
      setTimeout(() => {
        suppressNextClick = false;
      }, 50);
    }

    function beginDrag() {
      cancelPendingPress();
      if (activeDrag || !card.isConnected) return;

      if (typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(15);
        } catch (err) {
          // Ignore vibration restrictions
        }
      }

      const rect = card.getBoundingClientRect();
      const placeholder = document.createElement('div');
      placeholder.className = 'note-card-placeholder';
      placeholder.style.height = rect.height + 'px';
      notesListEl.insertBefore(placeholder, card);

      card.classList.add('dragging');
      card.style.top = rect.top + 'px';
      card.style.left = rect.left + 'px';
      card.style.width = rect.width + 'px';

      document.body.classList.add('is-dragging-card');

      activeDrag = {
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
      if (!e.isPrimary || activeDrag) return;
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
      const priority = normalizePriority(note.priority);
      const card = document.createElement('div');
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.className = 'note-card';
      card.dataset.noteId = note.id;
      card.dataset.priority = priority;

      card.addEventListener('click', () => {
        if (suppressNextClick) return;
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

      attachLongPressDrag(card);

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

      const dateEl = document.createElement('span');
      dateEl.className = 'note-card-date';
      dateEl.textContent = formatTimestamp(note.updatedAt);
      footerEl.appendChild(dateEl);

      if (priority !== 'none') {
        const priorityEl = document.createElement('span');
        priorityEl.className = 'note-card-priority ' + priority;
        priorityEl.textContent = PRIORITY_LABELS[priority];
        footerEl.appendChild(priorityEl);
      }

      card.appendChild(footerEl);
      notesListEl.appendChild(card);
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
      order: 0,
      createdAt: now,
      updatedAt: now
    };
    notes.unshift(note);
    syncNoteOrder();
    openNote(note.id, true);
  }

  function setPriorityUI(priority) {
    const normalized = normalizePriority(priority);
    priorityButtons.forEach((btn) => {
      const isSelected = btn.dataset.priority === normalized;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    });
  }

  function setActiveNotePriority(priority) {
    if (!activeNoteId) return;
    const note = notes.find((n) => n.id === activeNoteId);
    if (!note) return;
    const nextPriority = normalizePriority(priority);
    if (normalizePriority(note.priority) !== nextPriority) {
      note.priority = nextPriority;
      touchActiveNote(note);
    }
    setPriorityUI(nextPriority);
  }

  function touchActiveNote(note) {
    note.updatedAt = Date.now();
    editorMeta.textContent = formatFullTimestamp(note.updatedAt);
    saveNotes();
  }

  function renderChecklist(note, focusId) {
    if (!Array.isArray(note.checklist)) note.checklist = [];
    checklistItemsEl.innerHTML = '';

    note.checklist.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'checklist-row';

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
    noteTitleInput.value = note.title;
    noteContentInput.value = note.content;
    editorMeta.textContent = formatFullTimestamp(note.updatedAt);
    setPriorityUI(note.priority);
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
