'use strict';

const { useEffect, useState } = require('react');
const { jsx, jsxs } = require('react/jsx-runtime');
const { IconChevronDownOutlineRegular, Menu } = require('@deepseek-ai/dsh-client-ui-primitives');

function NativeMenuSelect({ label, items, selectedId, disabled, onSelect }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const expanded = open && !disabled;
  return jsx(Menu, {
    className: 'dab-menu-select',
    open: expanded,
    onClose: () => setOpen(false),
    portal: true,
    align: 'end',
    dense: true,
    autoFocus: true,
    items,
    selectedId,
    onSelect: (id) => {
      setOpen(false);
      if (id !== selectedId) onSelect(id);
    },
    anchor: jsxs('button', {
      type: 'button',
      className: 'dab-menu-select-trigger',
      disabled,
      'aria-label': label,
      'aria-haspopup': 'menu',
      'aria-expanded': expanded,
      onClick: () => setOpen((value) => !value),
      children: [
        jsx('span', { children: items.find((item) => item.id === selectedId)?.label }),
        jsx(IconChevronDownOutlineRegular, { size: 12 }),
      ],
    }),
  });
}

module.exports = { NativeMenuSelect };
