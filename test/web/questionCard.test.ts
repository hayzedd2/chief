import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuestionCard } from '../../src/web/components/QuestionCard';

describe('QuestionCard', () => {
  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  function render(
    props: Partial<React.ComponentProps<typeof QuestionCard>> = {},
  ): ReactTestRenderer {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        React.createElement(QuestionCard, {
          question: 'What would you like to do next?',
          options: ['Test Docket in Chief', 'Run sandbox tool test'],
          descriptions: [
            'Verify Chief discovers and calls your Docket MCP tools.',
            'Try the small greeting-project task.',
          ],
          onAnswer: vi.fn(async () => true),
          ...props,
        }),
      );
    });
    return renderer;
  }

  function radios(renderer: ReactTestRenderer) {
    return renderer.root.findAllByProps({ role: 'radio' });
  }

  function nextButton(renderer: ReactTestRenderer) {
    return renderer.root
      .findAllByType('button')
      .find((button) => button.props.type === 'submit')!;
  }

  async function submitForm(renderer: ReactTestRenderer) {
    const form = renderer.root.findByType('form');
    await act(async () => {
      form.props.onSubmit({ preventDefault: vi.fn() });
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('renders options with descriptions, number badges, and a disabled Next button', () => {
    const renderer = render();
    expect(renderer.root.findByType('h3').children).toEqual([
      'What would you like to do next?',
    ]);
    const optionButtons = radios(renderer);
    expect(optionButtons).toHaveLength(2);
    expect(optionButtons[0]!.props['aria-checked']).toBe(false);
    expect(JSON.stringify(renderer.toJSON())).toContain(
      'Verify Chief discovers and calls your Docket MCP tools.',
    );
    expect(nextButton(renderer).props.disabled).toBe(true);
  });

  it('sends the selected option and locks the card after success', async () => {
    const onAnswer = vi.fn(async () => true);
    const renderer = render({ onAnswer });

    act(() => {
      radios(renderer)[1]!.props.onClick();
    });
    expect(radios(renderer)[1]!.props['aria-checked']).toBe(true);
    expect(nextButton(renderer).props.disabled).toBe(false);

    await submitForm(renderer);

    expect(onAnswer).toHaveBeenCalledWith('Run sandbox tool test');
    expect(renderer.root.findAllByType('form')).toHaveLength(0);
    expect(radios(renderer).every((radio) => radio.props.disabled)).toBe(true);
  });

  it('sends a typed custom answer and clears the selected option', async () => {
    const onAnswer = vi.fn(async () => true);
    const renderer = render({ onAnswer });

    act(() => {
      radios(renderer)[0]!.props.onClick();
    });
    const input = renderer.root.findByProps({ 'aria-label': 'Type your answer' });
    act(() => {
      input.props.onChange({ target: { value: '  Something else  ' } });
    });

    expect(radios(renderer)[0]!.props['aria-checked']).toBe(false);
    await submitForm(renderer);
    expect(onAnswer).toHaveBeenCalledWith('Something else');
  });

  it('keeps the draft and shows an error when sending fails', async () => {
    const onAnswer = vi.fn(async () => false);
    const renderer = render({ onAnswer });
    const input = renderer.root.findByProps({ 'aria-label': 'Type your answer' });
    act(() => {
      input.props.onChange({ target: { value: 'Keep this draft' } });
    });

    await submitForm(renderer);

    expect(renderer.root.findByProps({ role: 'alert' }).children).toEqual([
      'Could not send your answer. Please try again.',
    ]);
    expect(
      renderer.root.findByProps({ 'aria-label': 'Type your answer' }).props.value,
    ).toBe('Keep this draft');
  });

  it('disables controls while active and treats answered questions as static', () => {
    const active = render({ active: true });
    expect(nextButton(active).props.disabled).toBe(true);
    expect(radios(active).every((radio) => radio.props.disabled)).toBe(true);

    const answered = render({ answered: true });
    expect(answered.root.findAllByType('form')).toHaveLength(0);
    expect(radios(answered).every((radio) => radio.props.disabled)).toBe(true);
  });
});
