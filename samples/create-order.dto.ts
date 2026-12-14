
import { ApiProperty } from '@nestjs/swagger';

export enum OrderStatus { PENDING = 'pending', PAID = 'paid' }

export class CreateOrderDto {
  @ApiProperty({ example: 'ORD-001' })
  @IsString()
  code: string;

  @IsEmail()
  customerEmail: string;

  @IsInt()
  @Min(1)
  @Max(10)
  quantity: number;

  @IsEnum(OrderStatus)
  status: OrderStatus;

  @IsOptional()
  @Length(5, 20)
  note?: string;

  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];

  shipping: { street: string; city: string };

  metadata?: Record<string, string>;

  createdAt: Date;

  private secret: string;

  total(): number {
    return 0;
  }
}

export interface OrderItemDto {
  productId: string;
  unitPrice: number;
  kind: 'physical' | 'digital';
}

export type Status = 'a' | 'b';
export type Pagination = {
  page: number;
  perPage: number;
};
