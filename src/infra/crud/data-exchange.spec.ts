import * as exceljs from 'exceljs';
import { Entity, Property } from '@mikro-orm/core';
import { BaseEntity } from '@/common/entity/base.entity';
import {
  buildImportTemplate,
  escapeFormula,
  resolveColumns,
} from './data-exchange';
import { defineResource } from './define-resource';

@Entity()
class SampleMember extends BaseEntity {
  @Property()
  email!: string;

  @Property()
  fullName!: string;

  @Property()
  role!: string;

  @Property()
  isActive!: boolean;

  @Property()
  password!: string;

  @Property()
  createdAtDate!: Date;
}

const SampleMemberResource = defineResource({
  entity: SampleMember,
  path: 'sample-members',
  columns: {
    email: {
      label: 'Email',
      type: 'email',
      required: true,
      key: true,
      example: 'member@example.com',
    },
    fullName: {
      label: 'Họ tên',
      type: 'string',
      required: true,
      example: 'Nguyễn Văn A',
    },
    role: {
      label: 'Vai trò',
      type: 'enum',
      enumLabels: { admin: 'Quản trị', staff: 'Nhân viên' },
      example: 'staff',
    },
    isActive: {
      label: 'Hoạt động',
      type: 'boolean',
    },
    password: {
      label: 'Mật khẩu',
      type: 'string',
      required: true,
      sensitive: true,
      example: 'NEVER_LEAK_THIS',
    },
    createdAtDate: {
      label: 'Ngày tạo',
      type: 'date',
      import: false,
    },
  },
});

describe('Phase 5 — data-exchange Pure Unit Specs', () => {
  it('resolveColumns dùng chung 1 hàm cho cả import và export: ẩn sensitive khi export, ẩn example của sensitive khi import', () => {
    const importCols = resolveColumns(SampleMemberResource, 'import');
    const exportCols = resolveColumns(SampleMemberResource, 'export');

    expect(importCols.map((c) => c.field)).toEqual([
      'email',
      'fullName',
      'role',
      'isActive',
      'password',
    ]);
    expect(
      importCols.find((c) => c.field === 'password')?.example,
    ).toBeUndefined();

    // Export tự động loại bỏ cột sensitive (password) và giữ cột import: false (createdAtDate)
    expect(exportCols.map((c) => c.field)).toEqual([
      'email',
      'fullName',
      'role',
      'isActive',
      'createdAtDate',
    ]);
  });

  it('escapeFormula chặn toàn bộ tiền tố Excel Formula Injection (=, +, -, @, tab, cr)', () => {
    expect(escapeFormula('=CMD()')).toBe("'=CMD()");
    expect(escapeFormula('  +SUM(A1:A2)')).toBe("'  +SUM(A1:A2)");
    expect(escapeFormula('-10+20')).toBe("'-10+20");
    expect(escapeFormula('@attacker')).toBe("'@attacker");
    expect(escapeFormula('\t=1+1')).toBe("'\t=1+1");
    expect(escapeFormula('Nguyễn Văn An')).toBe('Nguyễn Văn An');
    expect(escapeFormula(42)).toBe(42);
  });

  it('buildImportTemplate tạo đủ sheet Dữ liệu + Hướng dẫn + _Enums ẩn và gắn DataValidation theo dải ô (không lặp 10.000 dòng)', async () => {
    const buf = await buildImportTemplate(SampleMemberResource);
    const wb = new exceljs.Workbook();
    await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);

    const dataSheet = wb.getWorksheet('Dữ liệu');
    const guideSheet = wb.getWorksheet('Hướng dẫn');
    const enumSheet = wb.getWorksheet('_Enums');

    expect(dataSheet).toBeDefined();
    expect(guideSheet).toBeDefined();
    expect(enumSheet?.state).toBe('veryHidden');

    const headers = [1, 2, 3, 4, 5].map(
      (idx) => dataSheet?.getRow(1).getCell(idx).text ?? '',
    );
    expect(headers).toEqual([
      'Email *',
      'Họ tên *',
      'Vai trò',
      'Hoạt động',
      'Mật khẩu *',
    ]);

    // Dòng mẫu hiển thị nhãn tiếng Việt cho enum ('Nhân viên') và KHÔNG leak example của cột sensitive
    expect(dataSheet?.getRow(2).getCell(3).value).toBe('Nhân viên');
    expect(dataSheet?.getRow(2).getCell(5).value).toBeNull();

    expect(dataSheet?.getCell('C2').dataValidation).toMatchObject({
      type: 'list',
      formulae: ["'_Enums'!$A$1:$A$2"],
    });
    expect(dataSheet?.getCell('C5001').dataValidation).toMatchObject({
      type: 'list',
      formulae: ["'_Enums'!$A$1:$A$2"],
    });
    expect(dataSheet?.getCell('D5001').dataValidation).toMatchObject({
      type: 'list',
      formulae: ["'_Enums'!$B$1:$B$2"],
    });
  });
});
