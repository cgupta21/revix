import { PAGE_PRESETS, formatBytes, sanitizeFilename } from './limits.js';

export function createOrganizerController({
  $,
  pdfSession,
  setStatus,
  downloadBlob,
  onDocumentMutated,
  onSwitchToViewer,
}) {
  const orgGrid = $('#org-grid');
  let draggedPageId = null;
  let mergeQueue = [];
  let lastSplitOutputs = [];

  function syncToolbar() {
    const pages = pdfSession.getPages();
    const total = pages.length;
    const selected = pdfSession.selectedCount;
    $('#org-selection-count').textContent = `${selected} / ${total} selected`;

    const hasSelection = selected > 0;
    $('#org-rotate-90').disabled = !hasSelection;
    $('#org-rotate-180').disabled = !hasSelection;
    $('#org-rotate-270').disabled = !hasSelection;
    $('#org-duplicate').disabled = !hasSelection;
    $('#org-extract').disabled = !hasSelection;
    $('#org-delete').disabled = !hasSelection || selected >= total || total <= 1;
    $('#org-reverse').disabled = total <= 1;
    $('#org-deselect-all').disabled = !hasSelection;
    $('#org-select-all').disabled = total === 0 || selected === total;
  }

  function clearDropIndicators() {
    for (const card of orgGrid.querySelectorAll('.org-card')) {
      card.classList.remove('is-drop-before', 'is-drop-after');
    }
  }

  function renderGrid() {
    pdfSession.clearThumbnailCanvases();
    orgGrid.replaceChildren();
    const pages = pdfSession.getPages();

    pages.forEach((page, index) => {
      const card = document.createElement('div');
      card.className = 'org-card';
      if (pdfSession.isPageSelected(page.id)) {
        card.classList.add('is-selected');
      }
      card.setAttribute('role', 'listitem');
      card.tabIndex = 0;
      card.draggable = true;
      card.dataset.pageId = page.id;
      card.dataset.index = String(index);

      const top = document.createElement('div');
      top.className = 'org-card-top';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'org-checkbox';
      checkbox.checked = pdfSession.isPageSelected(page.id);
      checkbox.setAttribute('aria-label', `Select page ${page.pageNumber}`);
      checkbox.addEventListener('click', (event) => {
        event.stopPropagation();
        if (event.shiftKey) {
          pdfSession.selectRangeTo(page.id);
          renderSelectionClasses();
        } else {
          pdfSession.toggleSelect(page.id, checkbox.checked);
          card.classList.toggle('is-selected', pdfSession.isPageSelected(page.id));
          syncToolbar();
        }
      });

      const handle = document.createElement('span');
      handle.className = 'org-drag-handle';
      handle.textContent = '⋮⋮';
      handle.title = 'Drag to reorder';

      top.append(checkbox, handle);

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'org-thumb-wrap';
      const canvas = document.createElement('canvas');
      thumbWrap.append(canvas);

      thumbWrap.addEventListener('click', (event) => {
        if (event.shiftKey) {
          pdfSession.selectRangeTo(page.id);
        } else if (event.ctrlKey || event.metaKey) {
          pdfSession.toggleSelect(page.id);
        } else {
          pdfSession.selectSingle(page.id);
        }
        renderSelectionClasses();
      });

      thumbWrap.addEventListener('dblclick', () => {
        pdfSession.setPage(page.pageNumber);
        onSwitchToViewer();
      });

      const footer = document.createElement('div');
      footer.className = 'org-card-footer';

      const label = document.createElement('span');
      const badges = [];
      if (page.kind === 'blank') {
        badges.push('Blank');
      }
      if (page.rotationDelta !== 0) {
        badges.push(`${page.rotationDelta}°`);
      }
      label.innerHTML =
        `P${page.pageNumber}` +
        (badges.length ? ` <span class="org-badge">${badges.join(' ')}</span>` : '');

      const moveBtns = document.createElement('div');
      moveBtns.className = 'org-move-btns';

      const moveLeft = document.createElement('button');
      moveLeft.type = 'button';
      moveLeft.className = 'subtle';
      moveLeft.textContent = '‹';
      moveLeft.disabled = index === 0;
      moveLeft.setAttribute('aria-label', `Move page ${page.pageNumber} earlier`);
      moveLeft.addEventListener('click', async (event) => {
        event.stopPropagation();
        pdfSession.movePageByOffset(page.id, -1);
        await onDocumentMutated(`Moved page ${page.pageNumber} earlier`);
      });

      const moveRight = document.createElement('button');
      moveRight.type = 'button';
      moveRight.className = 'subtle';
      moveRight.textContent = '›';
      moveRight.disabled = index === pages.length - 1;
      moveRight.setAttribute('aria-label', `Move page ${page.pageNumber} later`);
      moveRight.addEventListener('click', async (event) => {
        event.stopPropagation();
        pdfSession.movePageByOffset(page.id, 1);
        await onDocumentMutated(`Moved page ${page.pageNumber} later`);
      });

      moveBtns.append(moveLeft, moveRight);
      footer.append(label, moveBtns);
      card.append(top, thumbWrap, footer);

      card.addEventListener('keydown', async (event) => {
        if (event.altKey && event.key === 'ArrowLeft' && index > 0) {
          event.preventDefault();
          pdfSession.movePageByOffset(page.id, -1);
          await onDocumentMutated(`Moved page ${page.pageNumber} earlier`);
        } else if (
          event.altKey &&
          event.key === 'ArrowRight' &&
          index < pages.length - 1
        ) {
          event.preventDefault();
          pdfSession.movePageByOffset(page.id, 1);
          await onDocumentMutated(`Moved page ${page.pageNumber} later`);
        }
      });

      card.addEventListener('dragstart', (event) => {
        draggedPageId = page.id;
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', page.id);
        }
      });

      card.addEventListener('dragover', (event) => {
        if (!draggedPageId || draggedPageId === page.id) {
          return;
        }
        event.preventDefault();
        clearDropIndicators();
        const rect = card.getBoundingClientRect();
        const isBefore = event.clientX < rect.left + rect.width / 2;
        card.classList.add(isBefore ? 'is-drop-before' : 'is-drop-after');
      });

      card.addEventListener('dragleave', () => {
        card.classList.remove('is-drop-before', 'is-drop-after');
      });

      card.addEventListener('drop', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!draggedPageId || draggedPageId === page.id) {
          clearDropIndicators();
          return;
        }
        const rect = card.getBoundingClientRect();
        const isBefore = event.clientX < rect.left + rect.width / 2;
        const currentPages = pdfSession.getPages();
        const fromIdx = currentPages.findIndex((p) => p.id === draggedPageId);
        let targetIdx = currentPages.findIndex((p) => p.id === page.id);
        if (fromIdx !== -1 && targetIdx !== -1) {
          if (!isBefore && fromIdx > targetIdx) {
            targetIdx += 1;
          } else if (isBefore && fromIdx < targetIdx) {
            targetIdx -= 1;
          }
          pdfSession.reorderPage(draggedPageId, targetIdx);
          draggedPageId = null;
          clearDropIndicators();
          await onDocumentMutated('Reordered pages');
        }
      });

      card.addEventListener('dragend', () => {
        draggedPageId = null;
        clearDropIndicators();
      });

      orgGrid.append(card);
      pdfSession.registerThumbnailCanvas(page.id, canvas);
    });

    syncToolbar();
    pdfSession
      .renderAllThumbnails(pdfSession.generation, { maxWidth: 160 })
      .catch(() => {});
  }

  function renderSelectionClasses() {
    for (const card of orgGrid.querySelectorAll('.org-card')) {
      const selected = pdfSession.isPageSelected(card.dataset.pageId);
      card.classList.toggle('is-selected', selected);
      const box = card.querySelector('.org-checkbox');
      if (box) {
        box.checked = selected;
      }
    }
    syncToolbar();
  }

  function confirmAction(message) {
    const dialog = $('#dialog-confirm');
    $('#confirm-message').textContent = message;
    return new Promise((resolve) => {
      const onClose = () => {
        dialog.removeEventListener('close', onClose);
        resolve(dialog.returnValue === 'confirm');
      };
      dialog.addEventListener('close', onClose);
      $('#confirm-cancel').onclick = () => {
        dialog.close('cancel');
      };
      $('#confirm-ok').onclick = (event) => {
        event.preventDefault();
        dialog.close('confirm');
      };
      dialog.showModal();
    });
  }

  function getInsertIndexFromChoice(choice) {
    const pages = pdfSession.getPages();
    if (choice === 'start') {
      return 0;
    }
    if (choice === 'after') {
      const selectedIds = new Set(pdfSession.getSelectedIds());
      if (selectedIds.size > 0) {
        let lastIdx = -1;
        pages.forEach((p, idx) => {
          if (selectedIds.has(p.id)) {
            lastIdx = idx;
          }
        });
        if (lastIdx !== -1) {
          return lastIdx + 1;
        }
      }
    }
    return pages.length;
  }

  function renderMergeList() {
    const list = $('#merge-list');
    list.replaceChildren();
    $('#merge-summary').textContent =
      `${mergeQueue.length} ${mergeQueue.length === 1 ? 'file' : 'files'} queued`;

    mergeQueue.forEach((item, index) => {
      const li = document.createElement('li');
      li.className = 'merge-item';

      const name = document.createElement('span');
      name.className = 'merge-item-name';
      name.textContent = item.useCurrentDocument
        ? `${item.name} (${pdfSession.pageCount}p · current)`
        : `${item.name} (${item.pageCount}p · ${formatBytes(item.bytes.byteLength)})`;

      const actions = document.createElement('div');
      actions.className = 'merge-item-actions';

      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'subtle compact-btn';
      up.textContent = '↑';
      up.disabled = index === 0;
      up.addEventListener('click', () => {
        [mergeQueue[index - 1], mergeQueue[index]] = [
          mergeQueue[index],
          mergeQueue[index - 1],
        ];
        renderMergeList();
      });

      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'subtle compact-btn';
      down.textContent = '↓';
      down.disabled = index === mergeQueue.length - 1;
      down.addEventListener('click', () => {
        [mergeQueue[index + 1], mergeQueue[index]] = [
          mergeQueue[index],
          mergeQueue[index + 1],
        ];
        renderMergeList();
      });

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'subtle compact-btn';
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        mergeQueue.splice(index, 1);
        renderMergeList();
      });

      actions.append(up, down, remove);
      li.append(name, actions);
      list.append(li);
    });
  }

  function bindEvents() {
    $('#org-select-all').addEventListener('click', () => {
      pdfSession.selectAll();
      renderSelectionClasses();
    });

    $('#org-deselect-all').addEventListener('click', () => {
      pdfSession.deselectAll();
      renderSelectionClasses();
    });

    for (const [id, angle] of [
      ['#org-rotate-90', 90],
      ['#org-rotate-180', 180],
      ['#org-rotate-270', 270],
    ]) {
      $(id).addEventListener('click', async () => {
        const updated = pdfSession.rotateSelectedPages(angle);
        await onDocumentMutated(`Rotated ${updated.length} page(s) by ${angle}°`);
      });
    }

    $('#org-duplicate').addEventListener('click', async () => {
      try {
        const created = pdfSession.duplicateSelectedPages();
        await onDocumentMutated(`Duplicated ${created.length} page(s)`);
      } catch (error) {
        setStatus(error?.message || 'Unable to duplicate pages');
      }
    });

    $('#org-delete').addEventListener('click', async () => {
      const count = pdfSession.selectedCount;
      if (count === 0) {
        return;
      }
      const ok = await confirmAction(
        `Delete ${count} selected ${count === 1 ? 'page' : 'pages'} from this session?`,
      );
      if (!ok) {
        return;
      }
      try {
        pdfSession.deleteSelectedPages();
        await onDocumentMutated(`Deleted ${count} page(s)`);
      } catch (error) {
        setStatus(error?.message || 'Unable to delete selected pages');
      }
    });

    $('#org-reverse').addEventListener('click', async () => {
      pdfSession.reversePages();
      await onDocumentMutated('Reversed page order');
    });

    $('#org-done').addEventListener('click', onSwitchToViewer);

    // Blank page dialog
    const blankDialog = $('#dialog-blank');
    const blankPreset = $('#blank-preset');
    const syncBlankFields = () => {
      const preset = PAGE_PRESETS[blankPreset.value];
      const isCustom = blankPreset.value === 'custom';
      $('#blank-custom-row').hidden = !isCustom;
      if (preset) {
        $('#blank-width').value = String(preset.width);
        $('#blank-height').value = String(preset.height);
      }
    };
    blankPreset.addEventListener('change', syncBlankFields);

    $('#org-insert-blank').addEventListener('click', () => {
      syncBlankFields();
      blankDialog.showModal();
    });
    $('#blank-cancel').addEventListener('click', () => blankDialog.close());
    $('#blank-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        const inserted = pdfSession.insertBlankPage({
          width: Number($('#blank-width').value),
          height: Number($('#blank-height').value),
          orientation: $('#blank-orientation').value,
          positionIndex: getInsertIndexFromChoice($('#blank-position').value),
        });
        blankDialog.close();
        await onDocumentMutated(`Inserted blank page at P${inserted.pageNumber}`);
      } catch (error) {
        setStatus(error?.message || 'Unable to insert blank page');
      }
    });

    // Insert from another PDF
    const insertInput = $('#pdf-insert-input');
    $('#org-insert-pdf').addEventListener('click', () => insertInput.click());
    insertInput.addEventListener('change', async () => {
      const file = insertInput.files[0];
      insertInput.value = '';
      if (!file) {
        return;
      }
      try {
        setStatus(`Validating ${file.name}…`);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await pdfSession.insertPdfPages(bytes, {
          name: file.name,
          positionIndex: getInsertIndexFromChoice('after'),
        });
        await onDocumentMutated(
          `Inserted ${res.insertedIds.length} page(s) from ${file.name}`,
        );
      } catch (error) {
        setStatus(error?.message || 'Unable to insert PDF pages');
      }
    });

    // Merge PDFs dialog
    const mergeDialog = $('#dialog-merge');
    const mergeInput = $('#pdf-merge-input');
    $('#org-merge').addEventListener('click', () => {
      mergeQueue = [
        {
          useCurrentDocument: true,
          name: pdfSession.getSummary().fileName || 'Current PDF',
        },
      ];
      $('#merge-error').hidden = true;
      renderMergeList();
      mergeDialog.showModal();
    });
    $('#merge-cancel').addEventListener('click', () => mergeDialog.close());
    $('#merge-add-files').addEventListener('click', () => mergeInput.click());
    mergeInput.addEventListener('change', async () => {
      const files = [...mergeInput.files];
      mergeInput.value = '';
      $('#merge-error').hidden = true;
      for (const file of files) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const validated = await pdfSession.validateExternalPdf(bytes, file.name);
          mergeQueue.push({
            useCurrentDocument: false,
            name: validated.name,
            bytes: validated.bytes,
            pageCount: validated.pageCount,
          });
        } catch (error) {
          $('#merge-error').textContent =
            `${file.name}: ${error?.message || 'Invalid PDF'}`;
          $('#merge-error').hidden = false;
        }
      }
      renderMergeList();
    });

    $('#merge-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      $('#merge-error').hidden = true;
      try {
        setStatus('Merging PDFs…');
        const res = await pdfSession.mergeDocuments(mergeQueue);
        mergeDialog.close();
        await onDocumentMutated(`Merged into ${res.pageCount} pages`);
      } catch (error) {
        $('#merge-error').textContent = error?.message || 'Unable to merge PDFs';
        $('#merge-error').hidden = false;
      }
    });

    // Extract selected pages
    $('#org-extract').addEventListener('click', async () => {
      try {
        setStatus('Extracting selected pages…');
        const base = pdfSession.getSummary().fileName.replace(/\.pdf$/i, '');
        const result = await pdfSession.extractSelectedPages(base);
        downloadBlob(
          new Blob([result.bytes], { type: 'application/pdf' }),
          result.filename,
        );
        setStatus(`Extracted ${result.pageCount} page(s) to ${result.filename}`);
      } catch (error) {
        setStatus(error?.message || 'Unable to extract selected pages');
      }
    });

    // Split PDF dialog
    const splitDialog = $('#dialog-split');
    const splitMode = $('#split-mode');
    const syncSplitFields = () => {
      $('#split-ranges-field').hidden = splitMode.value !== 'ranges';
      $('#split-interval-field').hidden = splitMode.value !== 'interval';
    };
    splitMode.addEventListener('change', syncSplitFields);

    $('#org-split').addEventListener('click', () => {
      lastSplitOutputs = [];
      $('#split-results').hidden = true;
      $('#split-error').hidden = true;
      syncSplitFields();
      splitDialog.showModal();
    });
    $('#split-close').addEventListener('click', () => splitDialog.close());

    $('#split-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      $('#split-error').hidden = true;
      try {
        setStatus('Splitting PDF…');
        lastSplitOutputs = await pdfSession.splitDocument({
          mode: splitMode.value,
          rangesText: $('#split-ranges').value,
          interval: Number($('#split-interval').value),
        });
        const list = $('#split-list');
        list.replaceChildren();
        $('#split-results-count').textContent =
          `${lastSplitOutputs.length} PDF ${lastSplitOutputs.length === 1 ? 'file' : 'files'} ready`;

        lastSplitOutputs.forEach((item) => {
          const li = document.createElement('li');
          li.className = 'split-item';
          const name = document.createElement('span');
          name.className = 'split-item-name';
          name.textContent = `${item.filename} (${item.pageCount}p)`;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'secondary compact-btn';
          btn.textContent = 'Download';
          btn.addEventListener('click', () => {
            downloadBlob(
              new Blob([item.bytes], { type: 'application/pdf' }),
              item.filename,
            );
          });
          li.append(name, btn);
          list.append(li);
        });

        $('#split-results').hidden = false;
        setStatus(`Split into ${lastSplitOutputs.length} PDF(s)`);
      } catch (error) {
        $('#split-error').textContent = error?.message || 'Unable to split PDF';
        $('#split-error').hidden = false;
        setStatus(error?.message || 'Split failed');
      }
    });

    $('#split-download-zip').addEventListener('click', () => {
      if (!lastSplitOutputs.length) {
        return;
      }
      const zipBytes = pdfSession.createSplitZip(lastSplitOutputs);
      const base = pdfSession.getSummary().fileName.replace(/\.pdf$/i, '');
      const zipName = sanitizeFilename(`${base}-split`, '.zip');
      downloadBlob(new Blob([zipBytes], { type: 'application/zip' }), zipName);
      setStatus(`Downloaded ${zipName}`);
    });
  }

  bindEvents();

  return {
    renderGrid,
    syncToolbar,
  };
}
