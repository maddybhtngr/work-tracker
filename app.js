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

  let notes = loadNotes();
  let activeNoteId = null;
  let searchQuery = '';

  const listView = document.getElementById('list-view');
  const editorView = document.getElementById('editor-view');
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
  const noteTitleInput = document.getElementById('note-title');
  const noteContentInput = document.getElementById('note-content');
  const checklistItemsEl = document.getElementById('checklist-items');
  const addChecklistBtn = document.getElementById('add-checklist-btn');

  const deleteModal = document.getElementById('delete-modal');
  const cancelDeleteBtn = document.getElementById('cancel-delete-btn');
  const confirmDeleteBtn = document.getElementById('confirm-delete-btn');

  function loadNotes() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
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

  function renderList() {
    const q = searchQuery.trim().toLowerCase();
    const filtered = notes
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((n) => {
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
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'note-card';
      card.addEventListener('click', () => openNote(note.id));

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

      const dateEl = document.createElement('span');
      dateEl.className = 'note-card-date';
      dateEl.textContent = formatTimestamp(note.updatedAt);
      card.appendChild(dateEl);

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
      createdAt: now,
      updatedAt: now
    };
    notes.push(note);
    saveNotes();
    openNote(note.id, true);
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
    activeNoteId = id;
    noteTitleInput.value = note.title;
    noteContentInput.value = note.content;
    editorMeta.textContent = formatFullTimestamp(note.updatedAt);
    renderChecklist(note);
    showView('editor');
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

  function closeEditor() {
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
        saveNotes();
      } else {
        persistActiveNote();
      }
    }
    activeNoteId = null;
    renderList();
    showView('list');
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
      saveNotes();
    }
    activeNoteId = null;
    closeDeleteModal();
    renderList();
    showView('list');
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
  backBtn.addEventListener('click', closeEditor);
  doneBtn.addEventListener('click', closeEditor);

  noteTitleInput.addEventListener('input', persistActiveNote);
  noteContentInput.addEventListener('input', persistActiveNote);
  addChecklistBtn.addEventListener('click', () => addChecklistItem());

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

  // Initial render
  renderList();
})();
