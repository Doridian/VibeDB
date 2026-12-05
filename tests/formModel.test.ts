import { describe, expect, it } from 'vitest';
import { boundField, calculatedExpr, newForm, nextControlName, parseForm, prop, section, serializeForm, type FormControl } from '../src/forms/formModel';

const text = (name: string, src: string): FormControl => ({ id: name, name, type: 'TextBox', section: 'detail', parentId: null, left: 0, top: 0, width: 1440, height: 255, props: { ControlSource: src } });

describe('form model', () => {
  it('round-trips and fills defaults', () => {
    const f = newForm();
    f.props.RecordSource = 'Customers';
    f.controls.push(text('Text0', 'City'));
    const back = parseForm(serializeForm(f));
    expect(back).toEqual(f);
    const partial = parseForm('{"props":{"Caption":"X"},"sections":[{"kind":"formHeader","enabled":true}],"controls":[]}');
    expect(partial.props.Caption).toBe('X');
    expect(partial.props.AllowEdits).toBe(true);
    expect(section(partial, 'formHeader').enabled).toBe(true);
    expect(section(partial, 'detail').enabled).toBe(true);
    expect(section(partial, 'pageHeader').enabled).toBe(false);
  });
  it('reads binding and defaults', () => {
    expect(boundField(text('a', '[Order Date]'))).toBe('Order Date');
    expect(boundField(text('a', '=1+1'))).toBeNull();
    expect(calculatedExpr(text('a', '=[A]&[B]'))).toBe('[A]&[B]');
    expect(prop(text('a', ''), 'SpecialEffect')).toBe('sunken');
  });
  it('names controls', () => {
    const f = newForm();
    expect(nextControlName(f, 'TextBox')).toBe('Text0');
    f.controls.push(text('Text0', ''), text('Text1', ''));
    expect(nextControlName(f, 'Label')).toBe('Label2');
    expect(nextControlName(f, 'TextBox')).toBe('Text2');
  });
});
