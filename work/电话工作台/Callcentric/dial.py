"""Callcentric destinations. DTMF and SIP destinations are separate inputs."""
import re

TEST='17771234567'

def normalize(raw):
    number=re.sub(r'[().\s-]','',str(raw or ''))
    if len(number)>19:raise ValueError('号码过长，请核对。')
    if number.startswith('+'):number='011'+number[1:]
    elif number.startswith('00'):number='011'+number[2:]
    if number.startswith('0111'):number=number[3:]
    if re.fullmatch('1?777[0-9]{7}',number):return '1'+number[-10:]
    if re.fullmatch('[2-9][0-9]{2}[2-9][0-9]{6}',number):number='1'+number
    if re.fullmatch('1[2-9][0-9]{2}[2-9][0-9]{6}|011[2-9][0-9]{6,14}',number):return number
    raise ValueError('请输入完整的北美号码，其他地区请加 + 和国家代码。')

def destination(d):
    number=normalize(d.get('number'))
    mode=d.get('mode')
    if mode not in ('talk','speaker','captions'):raise ValueError('请选择通话方式。')
    return number,mode
