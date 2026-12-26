import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionTitleInput } from '../../src/web/components/SessionTitleInput';

describe('SessionTitleInput', () => {
  let focus: ReturnType<typeof vi.fn>;
  let select: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    focus = vi.fn();
    select = vi.fn();
  });

  function render(
    props: Partial<React.ComponentProps<typeof SessionTitleInput>> = {},
  ): ReactTestRenderer {
    const fullProps: React.ComponentProps<typeof SessionTitleInput> = {
      initialTitle: 'Old title',
      onSave: vi.fn(async () => true),
      onCancel: vi.fn(),
      ...props,
    };
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(React.createElement(SessionTitleInput, fullProps), {
        createNodeMock: (element) =>
          element.type === 'input' ? { focus, select } : null,
      });
    });
    return renderer;
  }

  function inputOf(renderer: ReactTestRenderer) {
    return renderer.root.findByType('input');
  }

  it('autofocuses and selects the existing title on mount', () => {
    const renderer = render();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(1);
    expect(inputOf(renderer).props.value).toBe('Old title');
  });

  it('saves the normalized title on Enter', async () => {
    const onSave = vi.fn(async () => true);
    const onCancel = vi.fn();
    const renderer = render({ onSave, onCancel });

    act(() => {
      inputOf(renderer).props.onChange({ target: { value: '  New   title  ' } });
    });
    await act(async () => {
      inputOf(renderer).props.onKeyDown({
        key: 'Enter',
        preventDefault: vi.fn(),
        nativeEvent: { isComposing: false },
      });
    });

    expect(onSave).toHaveBeenCalledWith('New title');
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('cancels on Escape without saving', async () => {
    const onSave = vi.fn(async () => true);
    const onCancel = vi.fn();
    const renderer = render({ onSave, onCancel });

    await act(async () => {
      inputOf(renderer).props.onKeyDown({
        key: 'Escape',
        preventDefault: vi.fn(),
        nativeEvent: { isComposing: false },
      });
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('cancels on blur when unchanged and saves a changed title on blur', async () => {
    const unchangedSave = vi.fn(async () => true);
    const unchangedCancel = vi.fn();
    const unchanged = render({ onSave: unchangedSave, onCancel: unchangedCancel });
    await act(async () => {
      inputOf(unchanged).props.onBlur();
    });
    expect(unchangedCancel).toHaveBeenCalledTimes(1);
    expect(unchangedSave).not.toHaveBeenCalled();

    const onSave = vi.fn(async () => true);
    const renderer = render({ onSave });
    act(() => {
      inputOf(renderer).props.onChange({ target: { value: 'Renamed chat' } });
    });
    await act(async () => {
      inputOf(renderer).props.onBlur();
    });
    expect(onSave).toHaveBeenCalledWith('Renamed chat');
  });

  it('keeps the draft and marks the input invalid when saving fails', async () => {
    const onSave = vi.fn(async () => false);
    const renderer = render({ onSave });

    act(() => {
      inputOf(renderer).props.onChange({ target: { value: 'Draft title' } });
    });
    await act(async () => {
      inputOf(renderer).props.onKeyDown({
        key: 'Enter',
        preventDefault: vi.fn(),
        nativeEvent: { isComposing: false },
      });
    });

    const input = inputOf(renderer);
    expect(input.props.value).toBe('Draft title');
    expect(input.props['aria-invalid']).toBe(true);
    expect(input.props.title).toBe('Could not rename chat.');
  });

  it('does not save a blank title on Enter', async () => {
    const onSave = vi.fn(async () => true);
    const onCancel = vi.fn();
    const renderer = render({ onSave, onCancel });

    act(() => {
      inputOf(renderer).props.onChange({ target: { value: '   ' } });
    });
    await act(async () => {
      inputOf(renderer).props.onKeyDown({
        key: 'Enter',
        preventDefault: vi.fn(),
        nativeEvent: { isComposing: false },
      });
    });

    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(inputOf(renderer).props['aria-invalid']).toBe(true);
  });
});
